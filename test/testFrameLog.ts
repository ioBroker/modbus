/*
 * Tests for low-level raw Modbus frame logging at silly level (frameLog.logFrame): the formatter for
 * MBAP and RTU frames, and the hooks in the transports (TCP and RTU over TCP master, TCP slave).
 * Assertions use node:assert only (no chai).
 *
 * Run: npm test   (mocha + ts-node, see ../.mocharc.json)
 */
import assert from 'node:assert';
import { once } from 'node:events';
import { createConnection, createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import crc16modbus from '../src/lib/crc16modbus';
import { logFrame } from '../src/lib/modbus/frameLog';
import ModbusClientTCP from '../src/lib/modbus/transports/modbus-client-tcp';
import ModbusClientTcpRtu from '../src/lib/modbus/transports/modbus-client-tcp-rtu';
import ModbusServerTcp from '../src/lib/modbus/transports/modbus-server-tcp';

const HOST = '127.0.0.1';

/** Build an MBAP frame: [txn(2)][proto(2)][len(2)][unit(1)][pdu...] (as the TCP/UDP transports emit). */
function mbap(txnId: number, unitId: number, pdu: Buffer): Buffer {
    const header = Buffer.alloc(7);
    header.writeUInt16BE(txnId, 0);
    header.writeUInt16BE(0, 2);
    header.writeUInt16BE(1 + pdu.length, 4); // MBAP length counts unit id + PDU
    header.writeUInt8(unitId, 6);
    return Buffer.concat([header, pdu]);
}

/** Build an RTU frame: [unit][pdu...][crc lo][crc hi] */
function rtu(unitId: number, pdu: Buffer): Buffer {
    const data = Buffer.concat([Buffer.from([unitId]), pdu]);
    const crc = crc16modbus(data);
    return Buffer.concat([data, Buffer.from([crc & 0xff, crc >> 8])]);
}

/** Hex dump as the log shows it */
function hex(buf: Buffer): string {
    return buf.toString('hex').replace(/(..)(?!$)/g, '$1 ');
}

function capture(): { logger: ioBroker.Logger; messages: string[] } {
    const messages: string[] = [];
    const noop = (): void => {
        /* silent */
    };
    const logger = {
        silly: (msg: string) => messages.push(msg),
        debug: noop,
        info: noop,
        warn: noop,
        error: noop,
        level: 'silly',
    } as unknown as ioBroker.Logger;
    return { logger, messages };
}

const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

describe('frameLog.logFrame (raw frame logging at silly level)', () => {
    describe('MBAP frames (TCP, TLS, UDP)', () => {
        it('interprets a read request as REQ with address and quantity', () => {
            const { logger, messages } = capture();
            logFrame(logger, 'req', mbap(0x0003, 2, Buffer.from([0x03, 0x00, 0x00, 0x00, 0x02])));
            assert.strictEqual(messages.length, 1);
            assert.ok(
                messages[0].startsWith(
                    '[modbus REQ] FC3 read holding registers, address 0, quantity 2 (txn 0x0003 unit 2) :: ',
                ),
                messages[0],
            );
        });

        it('interprets a normal response as RSP', () => {
            const { logger, messages } = capture();
            logFrame(logger, 'rsp', mbap(0x0003, 2, Buffer.from([0x03, 0x04, 0x00, 0x0a, 0x00, 0x0b])));
            assert.ok(
                messages[0].startsWith(
                    '[modbus RSP] FC3 read holding registers OK, 4 data byte(s) (txn 0x0003 unit 2) :: ',
                ),
                messages[0],
            );
        });

        it('interprets an exception response as ERR with the exception code', () => {
            const { logger, messages } = capture();
            logFrame(logger, 'rsp', mbap(0x0003, 2, Buffer.from([0x83, 0x02])));
            assert.ok(
                messages[0].startsWith(
                    '[modbus ERR] FC3 read holding registers EXCEPTION 0x02 (ILLEGAL DATA ADDRESS) (txn 0x0003 unit 2) :: ',
                ),
                messages[0],
            );
        });

        it('says so when an exception response has no exception code', () => {
            const { logger, messages } = capture();
            logFrame(logger, 'rsp', mbap(0x0003, 2, Buffer.from([0x83])));
            assert.ok(
                messages[0].startsWith('[modbus ERR] FC3 read holding registers EXCEPTION without exception code'),
                messages[0],
            );
        });

        it('interprets writes: value of FC6, quantity of FC16', () => {
            const { logger, messages } = capture();
            logFrame(logger, 'req', mbap(1, 1, Buffer.from([0x06, 0x00, 0x10, 0x12, 0x34])));
            logFrame(logger, 'req', mbap(2, 1, Buffer.from([0x10, 0x00, 0x10, 0x00, 0x01, 0x02, 0x12, 0x34])));
            assert.ok(messages[0].startsWith('[modbus REQ] FC6 write single register, address 16, value 0x1234'));
            assert.ok(messages[1].startsWith('[modbus REQ] FC16 write multiple registers, address 16, quantity 1'));
        });

        it('includes the raw hex dump of the whole frame', () => {
            const { logger, messages } = capture();
            logFrame(logger, 'req', mbap(0x0001, 1, Buffer.from([0x03, 0x00, 0x00, 0x00, 0x01])));
            assert.ok(messages[0].endsWith(':: 00 01 00 00 00 06 01 03 00 00 00 01'), messages[0]);
        });

        it('dumps a frame that is too short for the MBAP header', () => {
            const { logger, messages } = capture();
            logFrame(logger, 'rsp', Buffer.from([0x00, 0x01, 0x00]));
            assert.strictEqual(messages[0], '[modbus RSP] (short frame, 3 byte(s)) :: 00 01 00');
        });

        it('tags the frames of the slave', () => {
            const { logger, messages } = capture();
            logFrame(logger, 'req', mbap(5, 1, Buffer.from([0x04, 0x00, 0x00, 0x00, 0x01])), { slave: true });
            assert.ok(messages[0].startsWith('[modbus slave REQ] FC4 read input registers'), messages[0]);
        });

        it('is a no-op when the logger has no silly method', () => {
            assert.doesNotThrow(() => logFrame({}, 'req', Buffer.from([0x01, 0x02])));
        });
    });

    describe('RTU frames (serial, RTU over TCP)', () => {
        it('interprets a request with unit and CRC', () => {
            const { logger, messages } = capture();
            logFrame(logger, 'req', rtu(1, Buffer.from([0x03, 0x00, 0x00, 0x00, 0x01])), { rtu: true });
            assert.strictEqual(
                messages[0],
                '[modbus REQ] FC3 read holding registers, address 0, quantity 1 (unit 1) :: 01 03 00 00 00 01 84 0a',
            );
        });

        it('interprets a response and an exception response', () => {
            const { logger, messages } = capture();
            logFrame(logger, 'rsp', rtu(7, Buffer.from([0x04, 0x02, 0x00, 0x2a])), { rtu: true });
            logFrame(logger, 'rsp', rtu(7, Buffer.from([0x84, 0x0b])), { rtu: true });
            assert.ok(
                messages[0].startsWith('[modbus RSP] FC4 read input registers OK, 2 data byte(s) (unit 7) :: '),
                messages[0],
            );
            assert.ok(
                messages[1].startsWith(
                    '[modbus ERR] FC4 read input registers EXCEPTION 0x0b (GATEWAY TARGET DEVICE FAILED TO RESPOND) (unit 7) :: ',
                ),
                messages[1],
            );
        });

        it('marks a frame with a wrong CRC', () => {
            const { logger, messages } = capture();
            const frame = rtu(1, Buffer.from([0x03, 0x02, 0x00, 0x2a]));
            frame[frame.length - 1] ^= 0xff;
            logFrame(logger, 'rsp', frame, { rtu: true });
            assert.ok(messages[0].includes('(unit 1, wrong CRC)'), messages[0]);
        });
    });

    describe('hooks in the transports', function () {
        this.timeout(10000);

        let server: Server | undefined;

        afterEach(async () => {
            if (server) {
                await new Promise<void>(resolve => server!.close(() => resolve()));
                server = undefined;
            }
        });

        /** Fake device: `handle` gets every chunk of received data */
        async function startDevice(handle: (socket: Socket, data: Buffer) => void): Promise<number> {
            server = createServer(socket => {
                socket.on('error', () => {
                    /* ignore */
                });
                socket.on('data', data => handle(socket, data));
            });
            await new Promise<void>(resolve => server!.listen(0, HOST, resolve));
            return (server.address() as AddressInfo).port;
        }

        it('TCP master logs the request it sends and the response it receives', async () => {
            const port = await startDevice((socket, data) => {
                socket.write(mbap(data.readUInt16BE(0), data[6], Buffer.from([0x03, 0x02, 0x00, 0x2a])));
            });
            const { logger, messages } = capture();
            const client = new ModbusClientTCP({ tcp: { host: HOST, port }, logger, timeout: 1000 });
            try {
                const connected = once(client, 'connect');
                client.connect();
                await connected;
                const result = await client.readHoldingRegisters(3, 0, 1);
                assert.deepStrictEqual(result.register, [42]);

                assert.deepStrictEqual(messages, [
                    '[modbus REQ] FC3 read holding registers, address 0, quantity 1 (txn 0x0001 unit 3) :: 00 01 00 00 00 06 03 03 00 00 00 01',
                    '[modbus RSP] FC3 read holding registers OK, 2 data byte(s) (txn 0x0001 unit 3) :: 00 01 00 00 00 05 03 03 02 00 2a',
                ]);
            } finally {
                client.close();
            }
        });

        it('RTU over TCP master logs the request it sends and the response it receives', async () => {
            const response = rtu(1, Buffer.from([0x03, 0x02, 0x00, 0x2a]));
            const port = await startDevice(socket => socket.write(response));
            const { logger, messages } = capture();
            const client = new ModbusClientTcpRtu({ tcp: { host: HOST, port }, logger, timeout: 1000 });
            try {
                const connected = once(client, 'connect');
                client.connect();
                await connected;
                const result = await client.readHoldingRegisters(1, 0, 1);
                assert.deepStrictEqual(result.register, [42]);

                assert.deepStrictEqual(messages, [
                    '[modbus REQ] FC3 read holding registers, address 0, quantity 1 (unit 1) :: 01 03 00 00 00 01 84 0a',
                    `[modbus RSP] FC3 read holding registers OK, 2 data byte(s) (unit 1) :: ${hex(response)}`,
                ]);
            } finally {
                client.close();
            }
        });

        it('TCP slave logs the request it receives and the response it sends', async () => {
            // a free port: the slave takes 502 for port 0
            const probe = createServer();
            await new Promise<void>(resolve => probe.listen(0, HOST, resolve));
            const port = (probe.address() as AddressInfo).port;
            await new Promise<void>(resolve => probe.close(() => resolve()));

            const { logger, messages } = capture();
            const slave = new ModbusServerTcp({
                logger,
                tcp: { hostname: HOST, port },
                units: { 1: { holding: Buffer.from([0x00, 0x2a]) } },
                defaultUnitId: 1,
            });
            await once(slave, 'listening');
            const socket = createConnection(port, HOST);
            try {
                await once(socket, 'connect');
                const answered = once(socket, 'data');
                socket.write(mbap(9, 1, Buffer.from([0x03, 0x00, 0x00, 0x00, 0x01])));
                await answered;
                await wait(20);

                assert.deepStrictEqual(
                    messages.filter(m => m.startsWith('[modbus slave')),
                    [
                        '[modbus slave REQ] FC3 read holding registers, address 0, quantity 1 (txn 0x0009 unit 1) :: 00 09 00 00 00 06 01 03 00 00 00 01',
                        '[modbus slave RSP] FC3 read holding registers OK, 2 data byte(s) (txn 0x0009 unit 1) :: 00 09 00 00 00 05 01 03 02 00 2a',
                    ],
                );
            } finally {
                socket.destroy();
                await new Promise<void>(resolve => slave.close(resolve));
            }
        });
    });
});
