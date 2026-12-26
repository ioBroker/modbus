/*
 * Serial master and slave with a fake serial port:
 * - Master: after a probe (device detection) without an answer, the queue was never processed again. The instance
 *   stopped polling until it was restarted, as a request in the queue has no timeout.
 * - Slave: a request that arrived in pieces, and the first one had 4 or 5 bytes (4 to 6 for FC15/FC16), was thrown
 *   away byte by byte and never answered.
 *
 * The first import of `serialport` in a process counts, so no other test may import the real one.
 */
import assert from 'node:assert';
import { EventEmitter } from 'node:events';
import crc16modbus from '../src/lib/crc16modbus';
import { Master } from '../src/lib/Master';
import ModbusServerSerial from '../src/lib/modbus/transports/modbus-server-serial';
import type { Options } from '../src/types';

const noop = (): void => {
    /* silent logger */
};
const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/** Stands in for `SerialPort`: what the client or server writes is passed to `onWrite` */
class FakeSerialPort extends EventEmitter {
    static last: FakeSerialPort | undefined;
    isOpen = true;
    onWrite: (frame: Buffer, port: FakeSerialPort) => void = noop;

    constructor() {
        super();
        FakeSerialPort.last = this;
        setTimeout(() => this.emit('open'), 20);
    }

    write(frame: Buffer, cb?: (err?: Error | null) => void): void {
        cb?.(null);
        this.onWrite(frame, this);
    }

    close(cb?: (err?: Error | null) => void): void {
        this.isOpen = false;
        cb?.(null);
        setImmediate(() => this.emit('close'));
    }
}

/** Bytes plus their CRC */
function rtu(...bytes: number[]): Buffer {
    const crc = crc16modbus(Buffer.from(bytes));
    return Buffer.from([...bytes, crc & 0xff, crc >> 8]);
}

const logger = {
    debug: noop,
    info: noop,
    silly: noop,
    warn: noop,
    error: noop,
    level: 'info',
} as unknown as ioBroker.Logger;

describe('serial', function () {
    this.timeout(10000);

    // `serialport` is imported by the client and the server when they are created
    const serialPortPath = require.resolve('serialport');
    before(() => {
        require.cache[serialPortPath] = {
            id: serialPortPath,
            filename: serialPortPath,
            loaded: true,
            exports: { SerialPort: FakeSerialPort },
        } as unknown as NodeJS.Module;
    });
    let master: Master | undefined;
    afterEach(() => {
        master?.close();
        master = undefined;
    });

    /** Master that polls the holding registers 10 and 20, each in a block of its own, and its open port */
    async function startMaster(
        onWrite: FakeSerialPort['onWrite'],
    ): Promise<{ client: any; states: Record<string, unknown[]> }> {
        const states: Record<string, unknown[]> = {};
        const adapter = {
            namespace: 'modbus.0',
            common: {},
            log: logger,
            setTimeout: (cb: () => void, ms: number): NodeJS.Timeout => setTimeout(cb, ms),
            clearTimeout: (timer: NodeJS.Timeout): void => clearTimeout(timer),
            setState: (id: string, val: unknown) => {
                (states[id] ||= []).push(val);
            },
            getStatesAsync: () => Promise.resolve({}),
        } as unknown as ioBroker.Adapter;
        const config = [10, 20].map(address => ({
            deviceId: 1,
            address,
            _address: address,
            type: 'uint16be',
            len: 1,
            factor: 1,
            offset: 0,
            id: `holdingRegisters.${address}`,
            fullId: `modbus.0.holdingRegisters.${address}`,
            poll: true,
        }));
        const empty = { deviceId: 1, blocks: [], config: [] };
        master = new Master(
            {
                config: { type: 'serial', serial: { comName: 'fake' }, timeout: 500, poll: 30, round: 1, recon: 1000 },
                devices: {
                    1: {
                        disInputs: empty,
                        coils: empty,
                        inputRegs: empty,
                        holdingRegs: {
                            deviceId: 1,
                            blocks: config.map((reg, i) => ({
                                start: reg.address,
                                count: 1,
                                startIndex: i,
                                endIndex: i + 1,
                            })),
                            config,
                        },
                    },
                },
                objects: {},
            } as unknown as Options,
            adapter,
        );
        FakeSerialPort.last = undefined;
        master.start();
        // the port is created asynchronously, and `open` comes after it
        const lastPort = (): FakeSerialPort | undefined => FakeSerialPort.last;
        while (!lastPort()) {
            await wait(0);
        }
        lastPort()!.onWrite = onWrite;
        return { client: (master as unknown as { modbusClient: any }).modbusClient, states };
    }

    it('master: polls on after a probe that is not answered', async () => {
        let reads = 0;
        const { client } = await startMaster((frame, port) => {
            // register 99 does not exist, the device is silent
            if (frame.readUInt16BE(2) !== 99) {
                reads++;
                setTimeout(() => port.emit('data', rtu(1, 3, 2, 0, 7)), 2);
            }
        });
        await wait(200);
        assert.ok(reads > 2, `${reads} reads before the probe`);

        await assert.rejects(client.readHoldingRegisters(1, 99, 1, { probe: true, timeout: 50 }), /timeout/);
        const answered = reads;
        await wait(400);
        assert.ok(reads > answered + 2, `${reads - answered} reads after the probe`);
    });

    it('master: does not take a late answer to a probe for the answer to the next request', async () => {
        const { client, states } = await startMaster((frame, port) => {
            // every register has its address as value
            const address = frame.readUInt16BE(2);
            setTimeout(() => port.emit('data', rtu(1, 3, 2, 0, address)), address === 99 ? 130 : 10);
        });
        await wait(200);
        await assert.rejects(client.readHoldingRegisters(1, 99, 1, { probe: true, timeout: 100 }), /timeout/);
        const { register } = await client.readHoldingRegisters(1, 20, 1);
        assert.deepStrictEqual(register, [20]);
        await wait(300);
        assert.deepStrictEqual([...new Set(states['holdingRegisters.10'])], [10]);
        assert.deepStrictEqual([...new Set(states['holdingRegisters.20'])], [20]);
    });

    const requests: [string, Buffer][] = [
        ['FC3', rtu(1, 3, 0, 0, 0, 2)],
        ['FC6', rtu(1, 6, 0, 0, 0, 5)],
        ['FC16', rtu(1, 16, 0, 0, 0, 1, 2, 0, 9)],
    ];
    for (const [name, request] of requests) {
        it(`slave: answers a ${name} request that arrives in two pieces`, async () => {
            const server = new ModbusServerSerial({
                logger,
                serial: { portName: 'fake' },
                deviceId: 1,
                units: { 1: { holding: Buffer.alloc(20) } },
            });
            try {
                await wait(50);
                const port = FakeSerialPort.last!;
                let answers = 0;
                port.onWrite = () => answers++;
                for (let first = 1; first < request.length; first++) {
                    port.emit('data', request.subarray(0, first));
                    await wait(2);
                    port.emit('data', request.subarray(first));
                    await wait(5);
                    assert.strictEqual(answers, first, `first piece with ${first} byte(s)`);
                }
            } finally {
                server.close();
            }
        });
    }

    it('slave: finds the request behind other bytes', async () => {
        const server = new ModbusServerSerial({
            logger,
            serial: { portName: 'fake' },
            deviceId: 1,
            units: { 1: { holding: Buffer.alloc(20) } },
        });
        try {
            await wait(50);
            const port = FakeSerialPort.last!;
            let answers = 0;
            port.onWrite = () => answers++;
            // the frame of another device, the start of a frame for this one, an unknown function code
            port.emit('data', rtu(2, 3, 0, 0, 0, 2));
            port.emit('data', Buffer.from([1, 3, 0, 0]));
            port.emit('data', rtu(1, 3, 0, 0, 0, 2));
            await wait(10);
            port.emit('data', Buffer.from([1, 99, 0, 0]));
            port.emit('data', rtu(1, 3, 0, 0, 0, 2));
            await wait(10);
            assert.strictEqual(answers, 2);
            // 00 10 and the CRC at the end of a request to another device look like the start of a write (FC16)
            port.emit('data', rtu(2, 3, 0, 0, 0, 16));
            port.emit('data', rtu(1, 3, 4, 0x4c, 0, 2));
            await wait(10);
            assert.strictEqual(answers, 3);
        } finally {
            server.close();
        }
    });
});
