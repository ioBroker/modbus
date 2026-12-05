/*
 * Function code for writes of holding registers (issue #811): a device may take only FC6 or only FC16, and that per
 * register. A register can have its own function code (`wfc`), and with `writeFcFallback` a write that times out or
 * is rejected with ILLEGAL FUNCTION is sent once more with the other function code, which is then kept for the
 * register until the restart.
 */
import assert from 'node:assert';
import { createServer, type Server, type Socket } from 'node:net';
import { Master } from '../src/lib/Master';
import type { Options } from '../src/types';

const HOST = '127.0.0.1';
const noop = (): void => {
    /* silent logger */
};

/** Addresses of the fake device: no answer to FC6 on one, ILLEGAL FUNCTION for FC16 on the other, neither on the third */
const NO_FC6 = 6610;
const NO_FC16 = 6607;
const NO_WRITE = 6620;

/**
 * Fake device: answers FC3 with the address as value. Records every write as `fc6:address=value` or
 * `fc16:address=value,value...`; a write it does not take is recorded with `!` (e.g. `!fc6:6610=90`)
 */
function startDevice(): Promise<{ server: Server; port: number; writes: string[] }> {
    const writes: string[] = [];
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
                    } else if (fc === 6) {
                        const entry = `fc6:${address}=${frame.readUInt16BE(10)}`;
                        if (address === NO_FC6 || address === NO_WRITE) {
                            // the device does not answer
                            writes.push(`!${entry}`);
                            continue;
                        }
                        writes.push(entry);
                        pdu = frame.subarray(7, 12);
                    } else if (fc === 16) {
                        const quantity = frame.readUInt16BE(10);
                        const values: number[] = [];
                        for (let i = 0; i < quantity; i++) {
                            values.push(frame.readUInt16BE(13 + i * 2));
                        }
                        const entry = `fc16:${address}=${values.join(',')}`;
                        if (address === NO_FC16 || address === NO_WRITE) {
                            writes.push(`!${entry}`);
                            pdu = Buffer.from([fc | 0x80, 0x01]); // ILLEGAL FUNCTION
                        } else {
                            writes.push(entry);
                            pdu = frame.subarray(7, 12);
                        }
                    } else {
                        pdu = Buffer.from([fc | 0x80, 0x01]);
                    }
                    const header = Buffer.alloc(7);
                    frame.copy(header, 0, 0, 4);
                    header.writeUInt16BE(pdu.length + 1, 4);
                    header.writeUInt8(frame.readUInt8(6), 6);
                    socket.write(Buffer.concat([header, pdu]));
                }
            });
        });
        server.listen(0, HOST, () => resolve({ server, port: (server.address() as { port: number }).port, writes }));
    });
}

function register(
    address: number,
    name: string,
    extra: Record<string, unknown> = {},
): Record<string, unknown> & { fullId: string } {
    const id = `holdingRegisters.${address}_${name}`;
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
        poll: false,
        cw: false,
        formula: '',
        ...extra,
    };
}

function makeMaster(
    port: number,
    registers: (Record<string, unknown> & { fullId: string })[],
    config: Record<string, unknown>,
): { master: Master; infos: string[]; warnings: string[] } {
    // 83 is polled, so the master has something to read
    const polled = register(83, 'Polled', { poll: true });
    const all = [polled, ...registers];
    const objects: Record<string, unknown> = {};
    for (const reg of all) {
        objects[reg.fullId] = {
            _id: reg.id,
            type: 'state',
            common: {},
            native: { ...reg, regType: 'holdingRegs' },
        };
    }
    const empty = { deviceId: 1, blocks: [], config: [] };
    const infos: string[] = [];
    const warnings: string[] = [];
    const adapter = {
        namespace: 'modbus.0',
        common: { loglevel: 'info' },
        log: {
            level: 'info',
            debug: noop,
            silly: noop,
            info: (m: string) => infos.push(m),
            warn: (m: string) => warnings.push(m),
            error: noop,
        },
        setTimeout: (cb: (...args: unknown[]) => void, ms: number, ...args: unknown[]): NodeJS.Timeout =>
            setTimeout(cb, ms, ...args),
        clearTimeout: (timer: NodeJS.Timeout): void => clearTimeout(timer),
        setState: (_id: string, _val: unknown, _ack: boolean, cb?: () => void): Promise<void> => {
            cb?.();
            return Promise.resolve();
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
            timeout: 300,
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
            alwaysUpdate: false,
            enableSanitization: false,
            writeRetryCount: 0,
            retryInterval: 10,
            doNotUseWriteMultipleRegisters: false,
            onlyUseWriteMultipleRegisters: false,
            writeFcFallback: false,
            ...config,
        },
        devices: {
            1: {
                disInputs: empty,
                coils: empty,
                inputRegs: empty,
                holdingRegs: {
                    deviceId: 1,
                    blocks: [{ start: 83, count: 1, startIndex: 0, endIndex: 1 }],
                    config: [polled],
                    cyclicWrite: [],
                },
            },
        },
        objects,
    } as unknown as Options;
    const master = new Master(options, adapter);
    return { master, infos, warnings };
}

function wait(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/** Waits until `check` is true, at most `ms` */
async function waitFor(check: () => boolean, ms = 3000): Promise<void> {
    const end = Date.now() + ms;
    while (!check() && Date.now() < end) {
        await wait(20);
    }
}

function write(master: Master, reg: { fullId: string }, val: number): void {
    // write() resolves only after 1.5 poll intervals; the write itself is followed through the device log
    void master.write(reg.fullId, { val, ack: false } as ioBroker.State);
}

describe('function code for writes of holding registers (issue #811)', function () {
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

    async function start(
        registers: (Record<string, unknown> & { fullId: string })[],
        config: Record<string, unknown>,
    ): Promise<{ writes: string[]; infos: string[]; warnings: string[] }> {
        const device = await startDevice();
        server = device.server;
        const created = makeMaster(device.port, registers, config);
        master = created.master;
        master.start();
        await wait(200);
        return { writes: device.writes, infos: created.infos, warnings: created.warnings };
    }

    it('falls back to FC16 when the device does not answer FC6, and keeps it', async () => {
        const reg = register(NO_FC6, 'MaxSoC');
        const { writes, infos, warnings } = await start([reg], { writeFcFallback: true });

        write(master!, reg, 90);
        await waitFor(() => writes.includes(`fc16:${NO_FC6}=90`));
        assert.deepStrictEqual(writes, [`!fc6:${NO_FC6}=90`, `fc16:${NO_FC6}=90`]);
        assert.ok(
            infos.some(m => m.includes('is written with FC16 from now on')),
            `infos: ${JSON.stringify(infos)}`,
        );
        assert.deepStrictEqual(warnings.filter(m => m.includes('Cannot write')), []);

        // the next write goes with FC16 at once
        await wait(200);
        write(master!, reg, 80);
        await waitFor(() => writes.includes(`fc16:${NO_FC6}=80`));
        assert.deepStrictEqual(writes.slice(2), [`fc16:${NO_FC6}=80`]);
    });

    it('falls back to FC6 when FC16 is rejected with ILLEGAL FUNCTION', async () => {
        const reg = register(NO_FC16, 'ChargeCurrent');
        const { writes } = await start([reg], { writeFcFallback: true, onlyUseWriteMultipleRegisters: true });

        write(master!, reg, 25);
        await waitFor(() => writes.includes(`fc6:${NO_FC16}=25`));
        assert.deepStrictEqual(writes, [`!fc16:${NO_FC16}=25`, `fc6:${NO_FC16}=25`]);

        await wait(100);
        write(master!, reg, 30);
        await waitFor(() => writes.includes(`fc6:${NO_FC16}=30`));
        assert.deepStrictEqual(writes.slice(2), [`fc6:${NO_FC16}=30`]);
    });

    it('uses the function code of the register and does not fall back from it', async () => {
        const own16 = register(NO_FC6, 'MaxSoC', { wfc: 16 });
        const own6 = register(NO_FC16, 'ChargeCurrent', { wfc: 6 });
        const { writes } = await start([own16, own6], { writeFcFallback: true, onlyUseWriteMultipleRegisters: true });

        write(master!, own16, 90);
        await waitFor(() => writes.length >= 1);
        write(master!, own6, 25);
        await waitFor(() => writes.length >= 2);
        assert.deepStrictEqual(writes, [`fc16:${NO_FC6}=90`, `fc6:${NO_FC16}=25`]);
    });

    it('does not fall back without writeFcFallback', async () => {
        const reg = register(NO_FC6, 'MaxSoC');
        const { writes, warnings } = await start([reg], {});

        write(master!, reg, 90);
        await waitFor(() => warnings.some(m => m.includes('Cannot write')));
        await wait(200);
        assert.deepStrictEqual(writes, [`!fc6:${NO_FC6}=90`]);
    });

    it('learns nothing when the other function code fails too', async () => {
        const reg = register(NO_WRITE, 'ReadOnly');
        const { writes, warnings } = await start([reg], { writeFcFallback: true });

        write(master!, reg, 1);
        await waitFor(() => warnings.some(m => m.includes('Cannot write')));
        assert.deepStrictEqual(writes, [`!fc6:${NO_WRITE}=1`, `!fc16:${NO_WRITE}=1`]);
        assert.ok(
            warnings.some(m => m.includes('Cannot write') && m.includes('ILLEGAL FUNCTION')),
            `warnings: ${JSON.stringify(warnings)}`,
        );

        // the next write starts with FC6 again
        await wait(300);
        write(master!, reg, 2);
        await waitFor(() => writes.length >= 4);
        assert.deepStrictEqual(writes.slice(2), [`!fc6:${NO_WRITE}=2`, `!fc16:${NO_WRITE}=2`]);
    });

    it('writes every register of a long value with FC6', async () => {
        const reg = register(7000, 'Energy', { type: 'uint32be', len: 2 });
        const { writes } = await start([reg], { doNotUseWriteMultipleRegisters: true });

        write(master!, reg, 0x12345);
        await waitFor(() => writes.length >= 2);
        assert.deepStrictEqual(writes, ['fc6:7000=1', `fc6:7001=${0x2345}`]);
    });
});
