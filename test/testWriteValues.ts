/*
 * What a write to a coil or holding register sends, and what a failed one does to the connection:
 * - a value without a number was sent as 0, also `true`
 * - a text was not cut to the length of its register and overwrote the registers behind it
 * - the cyclic write sent the value read before a write and so undid the write
 * - a write the device rejects, or a value that does not fit, closed a working connection, and the timer of the
 *   automatic reconnect then closed the new one too, so nothing was read until "recon" (60 s by default) was over
 */
import assert from 'node:assert';
import { createServer, type Server, type Socket } from 'node:net';
import { Master } from '../src/lib/Master';
import { writeValue } from '../src/lib/common';
import type { Options } from '../src/types';

const HOST = '127.0.0.1';
const NS = 'modbus.0';
const noop = (): void => {
    /* silent logger */
};
const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
/** Wait for a condition, fails after 3 s */
async function waitFor(condition: () => boolean, what: string): Promise<void> {
    for (const end = Date.now() + 3000; !condition(); await wait(2)) {
        assert.ok(Date.now() < end, `timeout: ${what}`);
    }
}

interface Device {
    server: Server;
    port: number;
    /** Holding registers */
    memory: Map<number, number>;
    /** Requests in the order they came in: `R<address>`, `W<address>=<value>`, `C<address>=<value>` */
    requests: string[];
    connections: number;
    /** Exception code for every write */
    rejectWrites?: number;
    /** This value is rejected with ILLEGAL DATA VALUE */
    rejectValue?: number;
    /** Time until the answer in ms */
    delay: number;
    /** So many FC6 writes get lost: neither executed nor answered (`LOST` in the requests) */
    loseWrites?: number;
    /** Requests are not answered */
    silent?: boolean;
}

/** Device with holding registers (FC3, FC6, FC16) and coils (FC5) */
function startDevice(): Promise<Device> {
    const device = { memory: new Map(), requests: [], connections: 0, delay: 0 } as unknown as Device;
    const answer = (request: Buffer): Buffer => {
        const fc = request.readUInt8(0);
        const address = request.readUInt16BE(1);
        const value = request.readUInt16BE(3); // or the quantity
        if (fc === 3) {
            device.requests.push(`R${address}`);
            const pdu = Buffer.alloc(2 + value * 2);
            pdu.writeUInt8(3, 0);
            pdu.writeUInt8(value * 2, 1);
            for (let i = 0; i < value; i++) {
                pdu.writeUInt16BE(device.memory.get(address + i) || 0, 2 + i * 2);
            }
            return pdu;
        }
        if (device.rejectWrites) {
            return Buffer.from([fc | 0x80, device.rejectWrites!]);
        }
        if (fc === 6 && value === device.rejectValue) {
            return Buffer.from([fc | 0x80, 3]);
        }
        if (fc === 5) {
            device.requests.push(`C${address}=${value ? 1 : 0}`);
        } else if (fc === 6) {
            device.requests.push(`W${address}=${value}`);
            device.memory.set(address, value);
        } else {
            for (let i = 0; i < value; i++) {
                device.requests.push(`W${address + i}=${request.readUInt16BE(6 + i * 2)}`);
                device.memory.set(address + i, request.readUInt16BE(6 + i * 2));
            }
        }
        return request.subarray(0, 5);
    };
    return new Promise(resolve => {
        const server = createServer((socket: Socket) => {
            device.connections++;
            socket.on('error', noop);
            // the master sends one request at a time
            socket.on('data', frame => {
                if (device.silent) {
                    return;
                }
                if (device.loseWrites && frame[7] === 6) {
                    device.loseWrites--;
                    device.requests.push('LOST');
                    return;
                }
                const pdu = answer(frame.subarray(7));
                const header = Buffer.from(frame.subarray(0, 7));
                header.writeUInt16BE(pdu.length + 1, 4);
                setTimeout(() => socket.write(Buffer.concat([header, pdu])), device.delay);
            });
        });
        server.listen(0, HOST, () =>
            resolve(Object.assign(device, { server, port: (server.address() as { port: number }).port })),
        );
    });
}

interface Reg {
    address: number;
    type?: string;
    len?: number;
    cw?: boolean;
}

const idOf = (address: number): string => `${NS}.holdingRegisters.${address}`;
const COIL = `${NS}.coils.3`;
const PULSE = `${NS}.coils.4`;

/** Master that polls every register in a block of its own, plus the coils 3 and 4 (pulse) that are not polled */
function startMaster(
    port: number,
    regs: Reg[],
    params: Record<string, unknown> = {},
): { master: Master; warnings: string[] } {
    const config = regs.map(({ address, type = 'uint16be', len = 1, cw = false }) => ({
        deviceId: 1,
        address,
        _address: address,
        type,
        len,
        cw,
        id: idOf(address).substring(NS.length + 1),
        fullId: idOf(address),
        factor: 1,
        offset: 0,
        poll: true,
        formula: '',
    }));
    const objects: Record<string, unknown> = {
        [COIL]: { native: { regType: 'coils', address: 3, deviceId: 1, poll: false } },
        [PULSE]: { native: { regType: 'coils', address: 4, deviceId: 1, poll: false, wp: true } },
    };
    config.forEach(reg => (objects[reg.fullId] = { native: { ...reg, regType: 'holdingRegs' } }));
    const empty = { deviceId: 1, blocks: [], config: [] };
    const warnings: string[] = [];
    const adapter = {
        namespace: NS,
        common: { loglevel: 'info' },
        log: {
            level: 'info',
            debug: noop,
            silly: noop,
            info: noop,
            warn: (m: string) => warnings.push(m),
            error: noop,
        },
        setTimeout: (cb: () => void, ms: number): NodeJS.Timeout => setTimeout(cb, ms),
        clearTimeout: (timer: NodeJS.Timeout): void => clearTimeout(timer),
        setState: noop,
        getStatesAsync: () => Promise.resolve({}),
        getStateAsync: () => Promise.resolve(null),
        delForeignObjectAsync: () => Promise.resolve(),
    } as unknown as ioBroker.Adapter;
    const options = {
        config: {
            type: 'tcp',
            tcp: { ip: HOST, port },
            timeout: 1000,
            defaultDeviceId: 1,
            disableLogging: true,
            poll: 50,
            waitTime: 0,
            round: 1,
            maxBlock: 100,
            pulseTime: 50,
            recon: 60000,
            ...params,
        },
        devices: {
            1: {
                disInputs: empty,
                coils: empty,
                inputRegs: empty,
                holdingRegs: {
                    deviceId: 1,
                    blocks: config.map((reg, i) => ({
                        start: reg.address,
                        count: reg.len,
                        startIndex: i,
                        endIndex: i + 1,
                    })),
                    config,
                    cyclicWrite: config.filter(reg => reg.cw).map(reg => reg.fullId),
                },
            },
        },
        objects,
    } as unknown as Options;
    const master = new Master(options, adapter);
    master.start();
    return { master, warnings };
}

describe('written values', function () {
    this.timeout(10000);

    let device: Device;
    let master: Master | undefined;

    beforeEach(async () => {
        device = await startDevice();
    });

    afterEach(done => {
        master?.close();
        master = undefined;
        device.server.close(() => done());
    });

    /** Write like the adapter does for a state change with ack=false */
    const write = (id: string, val: ioBroker.StateValue): void => {
        void master!.write(id, { val, ack: false } as ioBroker.State);
    };
    const writes = (): string[] => device.requests.filter(request => !request.startsWith('R'));

    for (const val of ['abc', '', null]) {
        it(`does not send ${JSON.stringify(val)} as 0`, async () => {
            const started = startMaster(device.port, [{ address: 10 }]);
            master = started.master;
            await wait(150);
            write(idOf(10), val);
            write(COIL, val);
            write(PULSE, val);
            await wait(150);
            assert.deepStrictEqual(writes(), []);
            assert.strictEqual(started.warnings.filter(text => text.includes('not a number')).length, 3);
        });
    }

    it('sends true and false as 1 and 0', async () => {
        ({ master } = startMaster(device.port, [{ address: 10 }]));
        await wait(150);
        for (const [id, val] of [
            [idOf(10), true],
            [idOf(10), false],
            [COIL, true],
            [COIL, 'false'],
        ] as [string, ioBroker.StateValue][]) {
            const count = writes().length;
            write(id, val);
            await waitFor(() => writes().length > count, `write of ${val}`);
        }
        assert.deepStrictEqual(writes(), ['W10=1', 'W10=0', 'C3=1', 'C3=0']);
    });

    for (const type of ['string', 'stringle'] as const) {
        it(`does not write a ${type} over the registers behind it`, async () => {
            for (const text of ['ABCD', 'ABCDEFGH']) {
                // exactly the registers, and longer
                assert.strictEqual(writeValue(type, text, 2).length, 4);
            }
            // a shorter text still ends with a zero
            assert.strictEqual(writeValue(type, 'AB', 4).length, 4);

            device.memory.set(12, 777);
            const started = startMaster(device.port, [{ address: 10, type, len: 2 }, { address: 12 }]);
            master = started.master;
            await wait(150);
            write(idOf(10), 'ABCD');
            await waitFor(() => writes().length > 1, 'first write');
            assert.strictEqual(device.memory.get(10), type === 'string' ? 0x4142 : 0x4241);
            assert.ok(!started.warnings.join().includes('is cut'));
            write(idOf(10), 'EFGHIJ');
            await waitFor(() => writes().length > 3, 'second write');
            await wait(20);
            assert.strictEqual(device.memory.get(11), type === 'string' ? 0x4748 : 0x4847);
            assert.strictEqual(device.memory.get(12), 777);
            assert.strictEqual(started.warnings.filter(text => text.includes('is cut')).length, 1);
        });
    }

    it('does not undo a write with the cyclic write', async () => {
        device.memory.set(10, 1);
        device.delay = 40;
        ({ master } = startMaster(device.port, [{ address: 10, cw: true }, { address: 50 }, { address: 90 }], {
            poll: 300,
        }));
        // the write comes after register 10 was read, and before the cyclic write at the end of the cycle
        await waitFor(() => device.requests.includes('R50'), 'read of register 50');
        write(idOf(10), 42);
        await wait(1000);
        assert.strictEqual(device.memory.get(10), 42);
        assert.ok(!writes().slice(writes().indexOf('W10=42')).includes('W10=1'), writes().join());

        // and the value of the device is taken again as soon as it was read
        const count = writes().length;
        await waitFor(() => writes().length > count, 'cyclic write');
        await wait(60); // the pause between two cycles
        device.memory.set(10, 7);
        await wait(1000);
        assert.strictEqual(device.memory.get(10), 7);
    });

    // with maxBlock 1 the cyclic write comes directly after the read of its register
    for (const maxBlock of [100, 1]) {
        it(`does not undo a write that comes while its register is read (maxBlock ${maxBlock})`, async () => {
            device.memory.set(10, 1);
            device.delay = 40;
            ({ master } = startMaster(device.port, [{ address: 10, cw: true }], { poll: 200, maxBlock }));
            await waitFor(() => writes().length > 0, 'first cycle');
            device.requests = [];
            await waitFor(() => device.requests.includes('R10'), 'read of register 10');
            write(idOf(10), 42);
            await wait(800);
            assert.strictEqual(device.memory.get(10), 42);
            assert.ok(!writes().includes('W10=1'), writes().join());
        });
    }

    it('does not undo a write when the device rejects the next one', async () => {
        device.memory.set(10, 1);
        device.rejectValue = 999;
        device.delay = 40;
        const regs = [{ address: 10, cw: true }, { address: 50 }, { address: 90 }, { address: 130 }, { address: 170 }];
        const started = startMaster(device.port, regs, { poll: 300 });
        master = started.master;
        await waitFor(() => device.requests.includes('R50'), 'read of register 50');
        write(idOf(10), 42);
        await waitFor(() => device.requests.includes('W10=42'), 'first write');
        write(idOf(10), 999);
        await wait(1000);
        assert.ok(
            started.warnings.some(text => text.includes('ILLEGAL DATA VALUE')),
            started.warnings.join(),
        );
        assert.strictEqual(device.memory.get(10), 42);
        assert.ok(!writes().includes('W10=1'), writes().join());
    });

    it('does not undo a write that is lost and sent again after its register was read', async () => {
        device.memory.set(10, 1);
        device.delay = 40;
        const regs = [{ address: 10, cw: true }, ...[50, 90, 130, 170, 210, 250].map(address => ({ address }))];
        ({ master } = startMaster(device.port, regs, {
            poll: 100,
            timeout: 200,
            writeRetryCount: 1,
            retryInterval: 100,
            keepConnectionOnTimeout: true,
        }));
        await waitFor(() => writes().length > 0, 'first cyclic write');
        await wait(60); // the pause between two cycles
        device.requests = [];
        device.loseWrites = 1;
        write(idOf(10), 42);
        await wait(1500);
        // the next cycle starts while the lost write waits for its timeout, so register 10 is read before the retry
        const log = device.requests.join();
        assert.ok(log.startsWith('LOST,R10,'), log);
        assert.ok(log.indexOf('W10=42') < log.indexOf('R250'), log);
        assert.ok(!writes().includes('W10=1'), log);
        assert.strictEqual(device.memory.get(10), 42);
    });

    it('keeps the connection when the device rejects a write', async () => {
        device.rejectWrites = 2; // ILLEGAL DATA ADDRESS
        const started = startMaster(device.port, [{ address: 10 }]);
        master = started.master;
        await wait(150);
        write(idOf(10), 5);
        await wait(100);
        const reads = device.requests.length;
        await wait(500);
        assert.ok(started.warnings.some(text => text.includes('ILLEGAL DATA ADDRESS')));
        assert.strictEqual(device.connections, 1);
        assert.ok(device.requests.length > reads + 3, 'the polling goes on');
    });

    it('keeps the connection when a value does not fit into the register', async () => {
        const started = startMaster(device.port, [{ address: 10 }]);
        master = started.master;
        await wait(150);
        write(idOf(10), 70000);
        await wait(1500); // a reconnect would come after 1 s
        assert.ok(started.warnings.some(text => text.includes('70000')));
        assert.strictEqual(device.connections, 1);
        assert.deepStrictEqual(writes(), []);
    });

    it('does not close the new connection after a reconnect on purpose', async () => {
        ({ master } = startMaster(device.port, [{ address: 10 }], {
            keepConnectionOnTimeout: true,
            timeout: 100,
            recon: 1000,
        }));
        await wait(150);
        device.silent = true;
        await wait(200);
        device.silent = false;
        // the master closes the connection 1 s after the timeout and opens a new one 1 s later
        await wait(3500);
        assert.strictEqual(device.connections, 2);
    });
});
