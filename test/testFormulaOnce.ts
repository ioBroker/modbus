/*
 * A register formula was compiled with `new Function()` on every poll, and a formula with a syntax error
 * logged the same warning on every poll. Now each formula is compiled once and an invalid one is reported once.
 */
import assert from 'node:assert';
import { createServer, type Server, type Socket } from 'node:net';
import { Master } from '../src/lib/Master';
import type { Options } from '../src/types';

const HOST = '127.0.0.1';
const noop = (): void => {
    /* silent logger */
};

/** Fake device: answers FC3 with the address as value */
function startDevice(): Promise<{ server: Server; port: number }> {
    return new Promise(resolve => {
        const server = createServer((socket: Socket) => {
            let buf = Buffer.alloc(0);
            socket.on('error', noop);
            socket.on('data', d => {
                buf = Buffer.concat([buf, d]);
                while (buf.length >= 6 && buf.length >= 6 + buf.readUInt16BE(4)) {
                    const frame = buf.subarray(0, 6 + buf.readUInt16BE(4));
                    buf = buf.subarray(frame.length);
                    const fc = frame.readUInt8(7);
                    const address = frame.readUInt16BE(8);
                    let pdu: Buffer;
                    if (fc === 3) {
                        const quantity = frame.readUInt16BE(10);
                        pdu = Buffer.alloc(2 + quantity * 2);
                        pdu.writeUInt8(3, 0);
                        pdu.writeUInt8(quantity * 2, 1);
                        for (let i = 0; i < quantity; i++) {
                            pdu.writeUInt16BE(address + i, 2 + i * 2);
                        }
                    } else {
                        pdu = Buffer.from([fc | 0x80, 1]);
                    }
                    const header = Buffer.alloc(7);
                    frame.copy(header, 0, 0, 4);
                    header.writeUInt16BE(pdu.length + 1, 4);
                    header.writeUInt8(frame.readUInt8(6), 6);
                    socket.write(Buffer.concat([header, pdu]));
                }
            });
        });
        server.listen(0, HOST, () => resolve({ server, port: (server.address() as { port: number }).port }));
    });
}

function register(address: number, formula: string, isScale = false): Record<string, unknown> {
    const id = `holdingRegisters.${address}_Reg`;
    return {
        deviceId: 1,
        address,
        _address: address,
        len: 1,
        type: 'uint16be',
        id,
        fullId: `modbus.0.${id}`,
        factor: 1,
        offset: 0,
        poll: true,
        cw: false,
        isScale,
        formula,
    };
}

function makeOptions(port: number): {
    options: Options;
    adapter: ioBroker.Adapter;
    warnings: string[];
    values: Record<string, ioBroker.StateValue>;
} {
    const config = [
        register(83, 'x * 2'),
        // syntax error
        register(84, 'x *'),
        // scale factor with its own formula, used by 86
        register(85, 'x * 10', true),
        register(86, 'x + sf[85]'),
    ];
    const objects: Record<string, unknown> = {};
    for (const reg of config) {
        objects[reg.fullId as string] = {
            _id: reg.id,
            type: 'state',
            common: {},
            native: { ...reg, regType: 'holdingRegs' },
        };
    }
    const empty = { deviceId: 1, blocks: [], config: [] };
    const warnings: string[] = [];
    const values: Record<string, ioBroker.StateValue> = {};
    const adapter = {
        namespace: 'modbus.0',
        common: { loglevel: 'info' },
        log: {
            level: 'info',
            debug: noop,
            silly: noop,
            info: noop,
            warn: (m: string) => warnings.push(m),
            error: noop,
        },
        setTimeout: (cb: (...args: unknown[]) => void, ms: number, ...args: unknown[]): NodeJS.Timeout =>
            setTimeout(cb, ms, ...args),
        clearTimeout: (timer: NodeJS.Timeout): void => clearTimeout(timer),
        setState: (id: string, val: ioBroker.StateValue): void => {
            values[id] = val;
        },
        getStatesAsync: (): Promise<Record<string, ioBroker.State>> => Promise.resolve({}),
        delForeignObjectAsync: (): Promise<void> => Promise.resolve(),
        getStateAsync: (): Promise<ioBroker.State | null> => Promise.resolve(null),
        terminate: noop,
    } as unknown as ioBroker.Adapter;
    const options = {
        config: {
            type: 'tcp',
            tcp: { ip: HOST, port },
            timeout: 500,
            defaultDeviceId: 1,
            multiDeviceId: false,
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
            alwaysUpdate: true,
            enableSanitization: false,
        },
        devices: {
            1: {
                disInputs: empty,
                coils: empty,
                inputRegs: empty,
                holdingRegs: {
                    deviceId: 1,
                    blocks: [{ start: 83, count: 4, startIndex: 0, endIndex: 4 }],
                    config,
                    cyclicWrite: [],
                },
            },
        },
        objects,
    } as unknown as Options;
    return { options, adapter, warnings, values };
}

describe('formulas', function () {
    this.timeout(10000);

    let server: Server | undefined;
    let master: Master | undefined;
    const OriginalFunction = globalThis.Function;

    afterEach(done => {
        globalThis.Function = OriginalFunction;
        master?.close();
        master = undefined;
        if (server) {
            server.close(() => done());
            server = undefined;
        } else {
            done();
        }
    });

    it('compiles each formula once and reports an invalid one once', async () => {
        // count how often a formula is compiled
        const compiled: string[] = [];
        globalThis.Function = new Proxy(OriginalFunction, {
            construct(target, args: string[]): object {
                compiled.push(args[args.length - 1]);
                return Reflect.construct(target, args) as object;
            },
        });

        const device = await startDevice();
        server = device.server;
        const { options, adapter, warnings, values } = makeOptions(device.port);
        master = new Master(options, adapter);
        master.start();
        // about 10 polls
        await new Promise(resolve => setTimeout(resolve, 1100));
        globalThis.Function = OriginalFunction;

        // the device answers with the address as value
        assert.strictEqual(values['holdingRegisters.83_Reg'], 166);
        // invalid formula: raw value as before
        assert.strictEqual(values['holdingRegisters.84_Reg'], 84);
        assert.strictEqual(values['holdingRegisters.86_Reg'], 86 + 850);

        assert.deepStrictEqual(
            compiled.sort(),
            ['return x * 10', 'return x + sf[85]', 'return x *', 'return x * 2'].sort(),
        );
        const formulaWarnings = warnings.filter(w => w.includes('not possible'));
        assert.strictEqual(formulaWarnings.length, 1, formulaWarnings.join('\n'));
        assert.ok(formulaWarnings[0].includes('x *'));
    });
});
