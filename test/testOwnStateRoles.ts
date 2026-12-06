/*
 * The states the adapter creates for itself must have official state roles:
 * `info.pollTime` had no role, `readNotify.*` and `info.adapterStarts` had `state` (for a read-only number: `value`),
 * and `info.adapterStarts` was writable although only the adapter counts it.
 */
import assert from 'node:assert';

// @iobroker/adapter-core needs a js-controller installation on load, so stub it just while loading the adapter class
const corePath = require.resolve('@iobroker/adapter-core');
const indexPath = require.resolve('../src/index');
require.cache[corePath] = {
    id: corePath,
    filename: corePath,
    loaded: true,
    exports: { Adapter: class {}, EXIT_CODES: {} },
} as unknown as NodeJS.Module;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const ModbusAdapter = require(indexPath).default;
delete require.cache[corePath];
delete require.cache[indexPath];

const noop = (): void => {};

/**
 * Runs parseConfig() of the adapter with the given settings and returns the objects it creates or extends.
 *
 * @param params instance settings
 * @param existing objects that exist already, as from an older version
 */
async function createdObjects(
    params: Record<string, unknown>,
    existing: Record<string, ioBroker.Object> = {},
): Promise<Record<string, ioBroker.Object>> {
    const objects: Record<string, ioBroker.Object> = { ...existing };
    const adapter = Object.create(ModbusAdapter.prototype);
    Object.assign(adapter, {
        namespace: 'modbus.0',
        log: { debug: noop, info: noop, warn: noop, error: noop, silly: noop },
        config: {
            params: { type: 'tcp', host: '127.0.0.1', port: 502, deviceId: 1, ...params },
            disInputs: [],
            coils: [],
            inputRegs: [],
            holdingRegs: [
                {
                    _address: 40001,
                    deviceId: 1,
                    name: 'Reg',
                    description: 'Reg',
                    type: 'uint16be',
                    len: 1,
                    factor: 1,
                    offset: 0,
                    poll: true,
                    role: 'value',
                },
            ],
        },
        getObjectAsync: (id: string): Promise<ioBroker.Object | null> => Promise.resolve(objects[id] ?? null),
        getStateAsync: (): Promise<null> => Promise.resolve(null),
        setStateAsync: (): Promise<void> => Promise.resolve(),
        setObjectAsync: (id: string, obj: ioBroker.Object): Promise<void> => {
            objects[id] = obj;
            return Promise.resolve();
        },
        setObjectNotExistsAsync: (id: string, obj: ioBroker.Object): Promise<void> => {
            objects[id] ||= obj;
            return Promise.resolve();
        },
        extendObjectAsync: (id: string, obj: Partial<ioBroker.Object>): Promise<void> => {
            const old = objects[id];
            objects[id] = { ...old, ...obj, common: { ...old?.common, ...obj.common } } as ioBroker.Object;
            return Promise.resolve();
        },
        delObjectAsync: (): Promise<void> => Promise.resolve(),
    });
    // any other adapter method that parseConfig() calls answers with an empty result
    const stub = new Proxy(adapter, {
        get: (target, prop, receiver): unknown =>
            prop in target ? Reflect.get(target, prop, receiver) : (): Promise<object> => Promise.resolve({}),
    });
    await stub.parseConfig();
    return objects;
}

describe('roles of the own states', () => {
    it('info.pollTime of a master has the role value', async () => {
        const objects = await createdObjects({ slave: '0' });
        const common = objects['info.pollTime'].common as ioBroker.StateCommon;
        assert.strictEqual(common.role, 'value');
        assert.strictEqual(common.write, false);
    });

    it('readNotify and info.adapterStarts of a slave are read-only values', async () => {
        const objects = await createdObjects({ slave: '1', notifyOnReadHoldingRegs: true });
        const notifyIds = Object.keys(objects).filter(
            id => id.startsWith('readNotify.') && objects[id].type === 'state',
        );
        assert.ok(notifyIds.length > 0, 'no readNotify state was created');
        for (const id of notifyIds) {
            assert.strictEqual((objects[id].common as ioBroker.StateCommon).role, 'value', id);
        }
        const starts = objects['info.adapterStarts'].common as ioBroker.StateCommon;
        assert.strictEqual(starts.role, 'value');
        assert.strictEqual(starts.write, false);
    });

    it('info.adapterStarts of an older version gets the role and write flag', async () => {
        const old = {
            _id: 'modbus.0.info.adapterStarts',
            type: 'state',
            common: { name: 'Adapter start count', role: 'state', type: 'number', read: true, write: true },
            native: {},
        } as unknown as ioBroker.Object;
        const objects = await createdObjects({ slave: '1' }, { 'info.adapterStarts': old });
        const starts = objects['info.adapterStarts'].common as ioBroker.StateCommon;
        assert.strictEqual(starts.role, 'value');
        assert.strictEqual(starts.write, false);
    });
});
