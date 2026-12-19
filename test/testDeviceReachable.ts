/*
 * Issue #45: which device answers.
 *
 * A TCP-to-RTU gateway whose device behind it is off answers every request with the exception
 * 0x0A/0x0B (gateway path unavailable / target device failed to respond), and with several device IDs
 * and `keepConnectionOnTimeout` a device that is off only produces timeouts. In both cases the
 * connection stays, so `info.connection` stayed `true` and only the warnings of the blocks showed it.
 *
 * Now every device counts as answering if at least one of its requests got an answer, also an
 * exception like ILLEGAL DATA ADDRESS, but not a timeout or 0x0A/0x0B. With several device IDs the
 * state `info.devices.<id>.connected` shows it, and `info.connection` is `false` only if no device
 * answered in the cycle.
 *
 * This drives the real `Master` over the real ModbusClientTCP against a fake gateway.
 * Assertions use node:assert only (no chai). No js-controller / real device involved.
 */
import assert from 'node:assert';
import { createServer, type Server, type Socket } from 'node:net';
import { Master } from '../src/lib/Master';
import type { Options } from '../src/types';

const HOST = '127.0.0.1';
const noop = (): void => {
    /* silent */
};

const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/** How a unit answers: normally, with this exception code, or not at all */
type Behaviour = 'ok' | 'silent' | number;

function mbap(transactionId: number, unitId: number, pdu: Buffer): Buffer {
    const header = Buffer.alloc(7);
    header.writeUInt16BE(transactionId, 0);
    header.writeUInt16BE(0, 2);
    header.writeUInt16BE(pdu.length + 1, 4);
    header.writeUInt8(unitId, 6);
    return Buffer.concat([header, pdu]);
}

/** Fake gateway: every unit answers FC3 as `behaviour` says (changeable while it runs) */
function startGateway(
    behaviour: Record<number, Behaviour>,
): Promise<{ server: Server; port: number; connections: () => number }> {
    let connections = 0;
    return new Promise(resolve => {
        const server = createServer((socket: Socket) => {
            connections++;
            let buf = Buffer.alloc(0);
            socket.on('error', noop);
            socket.on('data', d => {
                buf = Buffer.concat([buf, d]);
                while (buf.length >= 6 && buf.length >= 6 + buf.readUInt16BE(4)) {
                    const frame = buf.subarray(0, 6 + buf.readUInt16BE(4));
                    buf = buf.subarray(frame.length);
                    const unitId = frame.readUInt8(6);
                    const fc = frame.readUInt8(7);
                    const how = behaviour[unitId] ?? 'ok';
                    if (how === 'silent') {
                        continue;
                    }
                    const pdu = how === 'ok' ? Buffer.from([fc, 0x02, 0x00, 0x2a]) : Buffer.from([fc | 0x80, how]);
                    socket.write(mbap(frame.readUInt16BE(0), unitId, pdu));
                }
            });
        });
        server.listen(0, HOST, () =>
            resolve({ server, port: (server.address() as { port: number }).port, connections: () => connections }),
        );
    });
}

interface Log {
    states: { id: string; val: unknown }[];
    warnings: string[];
    infos: string[];
}

function makeFakeAdapter(log: Log): ioBroker.Adapter {
    return {
        namespace: 'modbus.0',
        common: { loglevel: 'info' },
        log: {
            level: 'info',
            debug: noop,
            silly: noop,
            info: (m: string) => log.infos.push(m),
            warn: (m: string) => log.warnings.push(m),
            error: noop,
        },
        setTimeout: (cb: (...args: unknown[]) => void, ms: number, ...args: unknown[]): NodeJS.Timeout =>
            setTimeout(cb, ms, ...args),
        clearTimeout: (timer: NodeJS.Timeout): void => clearTimeout(timer),
        setState(id: string, val: unknown, _ack: unknown, cb?: unknown): void {
            if (id.startsWith('info.')) {
                log.states.push({ id, val });
            }
            if (typeof cb === 'function') {
                (cb as (err: Error | null) => void)(null);
            }
        },
        getStatesAsync: (): Promise<Record<string, ioBroker.State>> => Promise.resolve({}),
        delForeignObjectAsync: (): Promise<void> => Promise.resolve(),
        getStateAsync: (): Promise<ioBroker.State | null> => Promise.resolve(null),
        terminate: noop,
    } as unknown as ioBroker.Adapter;
}

/** One holding register block (FC3, 1 register) per device */
function makeDevice(deviceId: number): unknown {
    const empty = { deviceId, blocks: [], config: [] };
    const id = `holdingRegisters.${deviceId}.0`;
    return {
        disInputs: empty,
        coils: empty,
        inputRegs: empty,
        holdingRegs: {
            deviceId,
            blocks: [{ start: 0, count: 1, startIndex: 0, endIndex: 1 }],
            config: [
                {
                    deviceId,
                    address: 0,
                    _address: 0,
                    len: 1,
                    type: 'uint16be',
                    id,
                    fullId: `modbus.0.${id}`,
                    factor: 1,
                    offset: 0,
                    poll: true,
                    formula: '',
                },
            ],
            cyclicWrite: [],
        },
    };
}

function makeOptions(port: number, deviceIds: number[], keepConnectionOnTimeout = false): Options {
    return {
        config: {
            type: 'tcp',
            tcp: { ip: HOST, port },
            timeout: 150,
            defaultDeviceId: deviceIds[0],
            multiDeviceId: deviceIds.length > 1,
            disableLogging: true,
            poll: 100,
            readInterval: 0,
            waitTime: 0,
            writeInterval: 0,
            round: 1,
            maxBlock: 100,
            maxBoolBlock: 128,
            recon: 50,
            keepAliveInterval: 0,
            alwaysUpdate: false,
            enableSanitization: false,
            keepConnectionOnTimeout,
        },
        devices: Object.fromEntries(deviceIds.map(id => [id, makeDevice(id)])),
        objects: {},
    } as unknown as Options;
}

/** The values a state got, in order */
function values(log: Log, id: string): unknown[] {
    return log.states.filter(s => s.id === id).map(s => s.val);
}

describe('which device answers (issue #45)', function () {
    this.timeout(10000);

    let server: Server | undefined;
    let master: Master | undefined;

    afterEach(done => {
        master?.close();
        master = undefined;
        if (server) {
            server.close(() => done());
            server = undefined;
        } else {
            done();
        }
    });

    async function run(
        behaviour: Record<number, Behaviour>,
        deviceIds: number[],
        ms: number,
        keepConnectionOnTimeout = false,
    ): Promise<{ log: Log; connections: () => number }> {
        const gateway = await startGateway(behaviour);
        server = gateway.server;
        const log: Log = { states: [], warnings: [], infos: [] };
        master = new Master(makeOptions(gateway.port, deviceIds, keepConnectionOnTimeout), makeFakeAdapter(log));
        master.start();
        await wait(ms);
        return { log, connections: gateway.connections };
    }

    it('shows the device behind a gateway that reports 0x0B as not answering, the other one as answering', async () => {
        const { log } = await run({ 1: 'ok', 2: 0x0b }, [1, 2], 700);

        assert.deepStrictEqual(values(log, 'info.devices.1.connected'), [false, true]);
        assert.deepStrictEqual(values(log, 'info.devices.2.connected'), [false]);
        // one device answers: the instance is connected, and it is written once and not on every cycle
        assert.deepStrictEqual(values(log, 'info.connection'), [false, true]);
        // one warning when the device stops answering, not one per cycle
        const notAnswering = log.warnings.filter(w => /\[DevID_2\] The device does not answer/.test(w));
        assert.strictEqual(notAnswering.length, 1, JSON.stringify(log.warnings));
        assert.ok(!log.warnings.some(w => /DevID_1\] The device does not answer/.test(w)));
    });

    it('sets info.connection to false if no device answers, without a reconnect', async () => {
        const { log, connections } = await run({ 1: 0x0a, 2: 0x0b }, [1, 2], 700);

        assert.deepStrictEqual(values(log, 'info.connection'), [false, true, false]);
        assert.deepStrictEqual(values(log, 'info.devices.1.connected'), [false]);
        assert.deepStrictEqual(values(log, 'info.devices.2.connected'), [false]);
        // the gateway answers, so the connection is fine
        assert.strictEqual(connections(), 1);
    });

    it('sets info.connection to false for a single device behind a gateway that reports 0x0B, without device states', async () => {
        const { log } = await run({ 1: 0x0b }, [1], 700);

        assert.deepStrictEqual(values(log, 'info.connection'), [false, true, false]);
        assert.ok(!log.states.some(s => s.id.startsWith('info.devices.')), JSON.stringify(log.states));
        assert.ok(log.warnings.some(w => /\[DevID_1\] The device does not answer/.test(w)));
    });

    it('counts another exception (ILLEGAL DATA ADDRESS) as an answer', async () => {
        const { log } = await run({ 1: 'ok', 2: 0x02 }, [1, 2], 700);

        assert.deepStrictEqual(values(log, 'info.devices.2.connected'), [false, true]);
        assert.ok(!log.warnings.some(w => /The device does not answer/.test(w)), JSON.stringify(log.warnings));
    });

    it('shows a device that only times out (keepConnectionOnTimeout) as not answering, the connection stays', async () => {
        const { log, connections } = await run({ 1: 'ok', 3: 'silent' }, [1, 3], 1200, true);

        assert.deepStrictEqual(values(log, 'info.devices.1.connected'), [false, true]);
        assert.deepStrictEqual(values(log, 'info.devices.3.connected'), [false]);
        assert.deepStrictEqual(values(log, 'info.connection'), [false, true]);
        assert.strictEqual(connections(), 1);
    });

    it('shows a device that answers again', async () => {
        const behaviour: Record<number, Behaviour> = { 1: 'ok', 2: 0x0b };
        const { log } = await run(behaviour, [1, 2], 500);
        behaviour[2] = 'ok';
        await wait(500);

        assert.deepStrictEqual(values(log, 'info.devices.2.connected'), [false, true]);
        assert.ok(
            log.infos.some(m => /\[DevID_2\] The device answers again/.test(m)),
            JSON.stringify(log.infos),
        );
    });
});
