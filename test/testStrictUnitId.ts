import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createConnection, type AddressInfo } from 'node:net';
import ModbusServerTcp from '../src/lib/modbus/transports/modbus-server-tcp';

const read = (transaction: number, unit: number): Buffer => {
    const frame = Buffer.from('000000000006000300000001', 'hex');
    frame.writeUInt16BE(transaction);
    frame[6] = unit;
    return frame;
};

describe('Strict TCP unit ID filtering', () => {
    for (const strictUnitId of [false, true]) {
        it(`preserves expected routing with strict filtering ${strictUnitId}`, async () => {
            const warnings: string[] = [];
            const noop = (): void => {};
            const port = 15505;
            const server = new ModbusServerTcp({
                logger: {
                    debug: noop,
                    info: noop,
                    error: noop,
                    silly: noop,
                    warn: (msg: string) => warnings.push(msg),
                    level: 'info',
                } as unknown as ioBroker.Logger,
                tcp: { hostname: '127.0.0.1', port },
                strictUnitId,
                units: { 25: { holding: Buffer.from([0, 25]) } },
                defaultUnitId: 25,
            });
            const [address] = (await once(server, 'listening')) as [AddressInfo];
            const socket = createConnection(address.port, '127.0.0.1');
            try {
                await once(socket, 'connect');
                let received = Buffer.alloc(0);
                socket.on('data', data => {
                    received = Buffer.concat([received, data]);
                });
                const foreign = read(1, 21);
                socket.write(foreign.subarray(0, 5));
                const foreignResponse = Buffer.from('00030000006b150368' + '00'.repeat(104), 'hex');
                socket.write(
                    Buffer.concat([
                        foreign.subarray(5),
                        ...(strictUnitId ? [foreignResponse] : []),
                        read(4, 0),
                        read(5, 255),
                        read(2, 25),
                    ]),
                );
                await new Promise<void>((resolve, reject) => {
                    const timer = setTimeout(() => reject(new Error('No expected response')), 1500);
                    const check = (): void => {
                        if (received.length >= (strictUnitId ? 11 : 44)) {
                            clearTimeout(timer);
                            resolve();
                        } else {
                            setTimeout(check, 10).unref();
                        }
                    };
                    check();
                });
                await new Promise(resolve => setTimeout(resolve, 50));
                assert.equal(received.length, strictUnitId ? 11 : 44);
                if (!strictUnitId) {
                    assert.deepEqual(
                        [0, 11, 22, 33].map(offset => received.readUInt16BE(offset)),
                        [1, 4, 5, 2],
                    );
                }
                assert.equal(received.readUInt16BE(received.length - 11), 2);
                assert.equal(received[received.length - 5], 25);
                assert.equal(received.readUInt16BE(received.length - 2), 25);
                assert.deepEqual(warnings, []);
            } finally {
                socket.destroy();
                await new Promise<void>(resolve => server.close(resolve));
            }
        });
    }
});
