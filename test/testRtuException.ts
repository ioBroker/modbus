/*
 * An exception response over RTU (serial, RTU over TCP).
 *
 * The RTU transports dropped an exception response (and logged it as an error), so the request waited
 * for its timeout: an ILLEGAL DATA ADDRESS looked like a device that does not answer, it took the whole
 * timeout, and the function code fallback of writes (issue #811) never saw ILLEGAL FUNCTION. Now the
 * exception reaches the client core and rejects the request at once, as over TCP.
 *
 * This drives the real ModbusClientTcpRtu against a fake RTU over TCP device. The serial client has
 * the same receive code. Assertions use node:assert only (no chai).
 */
import assert from 'node:assert';
import { once } from 'node:events';
import { createServer, type AddressInfo, type Server } from 'node:net';
import crc16modbus from '../src/lib/crc16modbus';
import ModbusClientTcpRtu from '../src/lib/modbus/transports/modbus-client-tcp-rtu';

const HOST = '127.0.0.1';
const noop = (): void => {
    /* silent */
};

/** Build an RTU frame: [unit][pdu...][crc lo][crc hi] */
function rtu(unitId: number, pdu: Buffer): Buffer {
    const data = Buffer.concat([Buffer.from([unitId]), pdu]);
    const crc = crc16modbus(data);
    return Buffer.concat([data, Buffer.from([crc & 0xff, crc >> 8])]);
}

describe('exception response over RTU over TCP', function () {
    this.timeout(10000);

    let server: Server;
    let client: ModbusClientTcpRtu;
    const errors: string[] = [];

    before(async () => {
        // address 0 answers with the value 42, every other address with ILLEGAL DATA ADDRESS
        server = createServer(socket => {
            socket.on('error', noop);
            socket.on('data', data => {
                const address = data.readUInt16BE(2);
                socket.write(
                    rtu(data[0], address === 0 ? Buffer.from([0x03, 0x02, 0x00, 0x2a]) : Buffer.from([0x83, 0x02])),
                );
            });
        });
        await new Promise<void>(resolve => server.listen(0, HOST, resolve));
        const logger = {
            debug: noop,
            info: noop,
            warn: noop,
            silly: noop,
            error: (m: string) => errors.push(m),
            level: 'info',
        } as unknown as ioBroker.Logger;
        client = new ModbusClientTcpRtu({
            tcp: { host: HOST, port: (server.address() as AddressInfo).port },
            logger,
            timeout: 2000,
        });
        client.on('error', noop);
        const connected = once(client, 'connect');
        client.connect();
        await connected;
    });

    after(async () => {
        client.close();
        await new Promise<void>(resolve => server.close(() => resolve()));
    });

    it('rejects the request with the exception at once, not after the timeout', async () => {
        const start = Date.now();
        await assert.rejects(client.readHoldingRegisters(1, 5, 1), (err: Error & { exceptionCode?: number }) => {
            assert.strictEqual(err.exceptionCode, 0x02, err.message);
            assert.match(err.message, /ILLEGAL DATA ADDRESS/);
            return true;
        });
        assert.ok(Date.now() - start < 1000, `took ${Date.now() - start} ms, the timeout is 2000 ms`);
        assert.deepStrictEqual(errors, [], 'the transport does not log the exception as an error');
    });

    it('reads the next request normally', async () => {
        const result = await client.readHoldingRegisters(1, 0, 1);
        assert.deepStrictEqual(result.register, [42]);
    });
});
