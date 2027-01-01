# @iobroker/modbus

This is a library that allows you to implement ioBroker Adapter that communicates via ModBus with devices.

It could accept a TSV file as a configuration. TSV files could be created as export in `ioBroker.modbus` adapter.

## Usage

You can find an example [here](https://github.com/ioBroker/ioBroker.modbus-solaredge).

### With constant TSV file (TypeScript)

```typescript
import ModbusTemplate, { tsv2registers } from '@iobroker/modbus';
import type { AdapterOptions } from '@iobroker/adapter-core';
import { readFileSync } from 'node:fs';
const adapterName = JSON.parse(readFileSync(`${__dirname}/../io-package.json`, 'utf8')).common.name;

export class ModbusAdapter extends ModbusTemplate {
    public constructor(adapterOptions: Partial<AdapterOptions> = {}) {
        const holdingRegs = tsv2registers('holdingRegs', `${__dirname}/../data/holdingRegs.tsv`);

        super(
            adapterName,
            adapterOptions,
            {
                params: {
                    // Do not show addresses in the object IDs
                    doNotIncludeAdrInId: true,
                        // Remove the leading "_" in the names
                        removeUnderscorePrefix: true,
                    // Do not show aliases, because we don't want to see addresses
                    showAliases: false,
                    // Replace holdingRegister (and so on) with "data" in the object names
                    registerTypeInName: 'data',
                },
                holdingRegs,
            },
        );
    }
}

// If started as allInOne mode => return function to create instance
if (require.main !== module) {
    // Export the constructor in compact mode
    module.exports = (options: Partial<AdapterOptions> | undefined) => new ModbusAdapter(options);
} else {
    // otherwise start the instance directly
    (() => new ModbusAdapter())();
}
```

### With constant TSV file (JavaScript)

```javascript
const IoBrokerModbus = require ('@iobroker/modbus');
const { readFileSync } = require('node:fs');
const adapterName = JSON.parse(readFileSync(`${__dirname}/../io-package.json`, 'utf8')).common.name;

export class ModbusAdapter extends ModbusTemplate {
    public constructor(options) {
        const holdingRegs = tsv2registers('holdingRegs', `${__dirname}/../data/holdingRegs.tsv`);

        super(adapterName, options, { holdingRegs });
    }
}

// If started as allInOne mode => return function to create instance
if (require.main !== module) {
    // Export the constructor in compact mode
    module.exports = options => new ModbusAdapter(options);
} else {
    // otherwise start the instance directly
    (() => new ModbusAdapter())();
}
```

### With a dynamic TSV file

```typescript
import ModbusTemplate, { tsv2registers } from '@iobroker/modbus';
import type { AdapterOptions } from '@iobroker/adapter-core';
import { readFileSync } from 'node:fs';
const adapterName = JSON.parse(readFileSync(`${__dirname}/../io-package.json`, 'utf8')).common.name;

export class ModbusAdapter extends ModbusTemplate {
    public constructor(options: Partial<AdapterOptions> = {}) {
        super(
            adapterName,
            options,
            {
                params: {
                    port: 520, // you can override all parameters here
                },
                parameterNameForFile: 'deviceType', // name of the attribute in config to read files from
                adapterRootDirectory: `${__dirname}/..`, // adapter diractory
            }
        );
    }
}

// If started as allInOne mode => return function to create instance
if (require.main !== module) {
    // Export the constructor in compact mode
    module.exports = (options: Partial<AdapterOptions> | undefined) => new ModbusAdapter(options);
} else {
    // otherwise start the instance directly
    (() => new ModbusAdapter())();
}
```

In the second example the adapter will read from its configuration attribute `deviceType` the type of the device and tries to find a file:

- `<adapterDirectory>/<valueOfDeviceType>` - holding registers
- or `<adapterDirectory>/<valueOfDeviceType without '.tsv'>inputRegs.tsv` - for input registers

If the value of `deviceType` is `data/holdingRegs.tsv` or `data/holdingRegs` the adapter will search for file `<adapterDirectory>/data/holdingRegs.tsv`.

If the value of `deviceType` is `data/m100.tsv` or `data/m100` the adapter will search for files `<adapterDirectory>/data/m100coils.tsv`, `<adapterDirectory>/data/m100disInputs.tsv`, `<adapterDirectory>/data/m100inputRegs.tsv`, `<adapterDirectory>/data/m100holdingRegs.tsv`

## Device IDs and TCP server filtering

The `params.multiDeviceId` option allows registers to be assigned to different Modbus device IDs, for example when a master polls several devices and exposes their data through its TCP proxy.

Set `params.strictUnitId: true` to make the built-in Modbus TCP server (slave or proxy) silently discard complete frames addressed to any unit ID that it does not serve. This is useful with transparent RTU-to-TCP gateways on shared RS485 buses, where the server may receive requests and responses for other devices. Discarded frames generate neither a Modbus exception response nor a warning.

The option defaults to `false` and does not affect the serial server or the master transport. With strict filtering enabled, unit IDs 0 (broadcast) and 255 (neutral TCP unit ID) are also discarded unless explicitly configured as served IDs. This is intentional: a gateway on a shared bus must not respond to unrelated frames, including broadcasts. Leave the option disabled for TCP masters that rely on the existing fallback to the default unit, including masters sending 255 instead of the configured ID.

## Signed int8 in 16-bit registers

A Modbus register is 16 bits wide, so an 8-bit value occupies one register and one byte stays unused. Which byte carries the value depends on the endianness suffix:

| Type suffix  | Value byte                     | Unused (pad) byte  |
|--------------|--------------------------------|--------------------|
| `…8be`       | low byte (register bits 7:0)   | high byte          |
| `…8le`       | high byte (register bits 15:8) | low byte           |

> Note: the naming is counter-intuitive — `be` puts the 8 bits into the **lower** half of the register, `le` into the **upper** half.

For the signed types `int8be`/`int8le` the pad byte is set to `0x00` (zero extension). Reading the value back through this library is always correct (it reads only the value byte via `readInt8`). The difference is only visible to a **foreign master** that reads the whole register as int16:

- `int8be` `-5` → bytes `00 FB` → int16 = **+251** (the sign is lost unless the master reads just the low byte as int8).

If you need a foreign master to read the value correctly as int16, use the sign-extended variants:

- `signExtendedInt8be` `-5` → bytes `FF FB` → **big-endian** int16 = `-5`
- `signExtendedInt8le` `-5` → bytes `FB FF` → **little-endian** int16 = `-5`

They sign-extend the value into the pad byte instead of zeroing it. Reading through the library still returns the signed value (it reads only the value byte, which is robust against counterparts that leave garbage in the pad byte).

**Out-of-range values differ between the two families.** `int8be`/`int8le` mask the value to 8 bits (a value outside −128…127 wraps silently). The `signExtended…` types instead **reject** an out-of-range value: they emit the standard `Can not write value …` warning and leave the register unchanged — consistent with the other numeric register types.

To convert an existing TSV from the zero-padded to the sign-extended types (know your tools):

```bash
sed -i -E 's/\tint8be\t/\tsignExtendedInt8be\t/g; s/\tint8le\t/\tsignExtendedInt8le\t/g' holdingRegs.tsv
```

(The surrounding tabs anchor the match to the whole `type` column, so `uint8be` is not touched.) Keep the out-of-range difference above in mind: after the conversion, values outside −128…127 are no longer wrapped but warned about and dropped.

## Exact 64-bit values

A JavaScript number is a double: it represents integers exactly only up to 2^53. The numeric types `int64be`/`int64le`/`uint64be`/`uint64le` therefore silently round anything larger — an energy counter or a device serial number can come out wrong in the last digits.

If you need the full 64-bit range, use the string variants `int64bestr`/`int64lestr`/`uint64bestr`/`uint64lestr`. They occupy the same 4 registers and the same byte order, but the state is a `string` holding the exact decimal value:

| Type          | State value for bytes `FF FF FF FF FF FF FF FF`   |
|---------------|---------------------------------------------------|
| `uint64be`    | `18446744073709552000` (rounded)                  |
| `uint64bestr` | `"18446744073709551615"` (exact)                  |

Like the other string types they are **not** scaled: `factor`, `offset` and `round` are ignored. A value that is not a valid integer string is rejected with the standard `Can not write value …` warning and leaves the register unchanged.

## Read notifications (slave mode)

In slave mode the adapter is the server, so a read by the connected master is normally invisible — only writes reach the adapter. The read notifications make it visible: for every mapped register a counter state is created in a parallel tree under `readNotify.`, and it is incremented whenever a master reads that register.

```
modbus.0.holdingRegisters.40001_Temperature            ← the value
modbus.0.readNotify.holdingRegisters.40001_Temperature ← how often it was read
```

Configured per register type:

| Parameter | Effect |
|-----------|--------|
| `notifyOnReadCoils`       | notifications for coils (FC1) |
| `notifyOnReadDisInputs`   | notifications for discrete inputs (FC2) |
| `notifyOnReadInputRegs`   | notifications for input registers (FC4) |
| `notifyOnReadHoldingRegs` | notifications for holding registers (FC3) |
| `notifyOnReadExpire`      | seconds after which a notification state expires (`0` = never) |

Notes:

- The states are written with `ack: true`, so they never re-enter the adapter's own `stateChange` handler.
- With `notifyOnReadExpire` a state disappears if the register is not read for that many seconds. That turns the counter into a watchdog on the master: *state present = the master is still polling*.
- The counter lives in memory and restarts at 1 after an adapter restart. `info.adapterStarts` counts the restarts, so a script can tell that reset from an anomaly.
- Every read produces one state write **per covered register**. With a fast master and many mapped registers this is a noticeable amount of state traffic — enable the notifications only for the register types you actually evaluate.
- Switching a flag off removes the corresponding part of the `readNotify` tree on the next adapter start.

## Function code for writes of holding registers

A holding register is written with FC6 (write single register, one request per register) or FC16 (write multiple registers). Which one is used:

1. `wfc` of the register: `6` or `16`. Empty = as the instance settings say.
2. With `writeFcFallback`: the function code that worked for this register before, see below.
3. The instance settings: FC16 with `onlyUseWriteMultipleRegisters` and for registers longer than one word (unless `doNotUseWriteMultipleRegisters`), FC6 otherwise.

Some devices take only one of them, and that per register: e.g. one register can be written only with FC16 and another one only with FC6 (ioBroker.modbus issue #811). Give such registers their own `wfc`, or set `writeFcFallback` (master): a write of a register without `wfc` that times out or is answered with `ILLEGAL FUNCTION` is sent once more with the other function code. If that works, the register is written with it until the adapter restarts, and the log says which `wfc` to set to skip the first attempt. If it fails too, nothing is learned and the error of the second attempt is logged.

Notes:

- The first write of such a register takes longer: it waits for the timeout of the first attempt.
- If only the answer to the first attempt was lost, the device gets the value twice. That does not matter for a setpoint, but it can for a register that triggers an action. `writeFcFallback` is off by default.
- FC6 writes a value longer than one word register by register, so the device can see the first half before the second one.

## Raw frames in the log

At log level `silly` every Modbus frame on the wire is logged with what it means, the unit and the raw bytes, for all transports and for master and slave:

```
silly [modbus REQ] FC4 read input registers, address 0, quantity 1 (txn 0x001f unit 2) :: 00 1f 00 00 00 06 02 04 00 00 00 01
silly [modbus RSP] FC4 read input registers OK, 2 data byte(s) (txn 0x001f unit 2) :: 00 1f 00 00 00 05 02 04 02 00 5f
silly [modbus ERR] FC3 read holding registers EXCEPTION 0x0b (GATEWAY TARGET DEVICE FAILED TO RESPOND) (unit 3) :: 03 83 0b a1 37
```

RTU frames (serial, RTU over TCP) show the unit and, if it is wrong, `wrong CRC`. The slave logs `[modbus slave REQ]` and `[modbus slave RSP]`. Below `silly` nothing of it appears.

## Which device answers (master)

A device counts as answering in a poll cycle if at least one of its requests got an answer. Any answer counts, also an exception like `ILLEGAL DATA ADDRESS`, but not a timeout and not the gateway exceptions `0x0A` (gateway path unavailable) and `0x0B` (gateway target device failed to respond), which a TCP-to-RTU gateway sends when the device behind it is off.

- `info.connection` is `true` while connected and at least one device answers. It is `false` if no device answered in the last cycle, also if the connection itself works (e.g. the gateway answers, but its device is off).
- With more than one device ID every device gets the state `info.devices.<id>.connected` (role `indicator.reachable`), so a device that does not answer is visible while the others keep `info.connection` at `true`. The states of device IDs that are no longer configured are removed at the start.
- The log has one warning when a device stops answering and one info when it answers again, and not one per cycle.

## Serial port

If you want to use serial port, you have to include `serialport` package into 'package.json' of your adapter, because `@iobroker/modbus` does not have this dependency by default.

## Test

There are some programs in folder `test` to test the TCP communication:

- Ananas32/64 is a slave simulator (only holding registers and inputs, no coils and digital inputs)
- RMMS is a master simulator
- mod_RSsim.exe is a slave simulator. It can be that you need [Microsoft Visual C++ 2008 SP1 Redistributable Package](https://www.microsoft.com/en-us/download/details.aspx?id=5582) to start it (because of a Side-By-Side error).

## Changelog
<!--
	Placeholder for the next version (at the beginning of the line):
	### **WORK IN PROGRESS**
-->
### **WORK IN PROGRESS**
- (@Schimi1983) Master with "Write retries" or "Try the other function code if a write fails": a value that is written while the device is off no longer stops the polling until the restart of the instance. The write fails with a warning, as it does without retries, and the master reconnects

### 7.16.1 (2026-12-30)
- (@GermanBluefox) Master with "Keep the connection on a timeout": if no device answered, a device that is back is polled again, also if the first device stays silent. The master reconnected after every timeout of the first device and never came to the others

### 7.16.0 (2026-12-29)
- (@Schimi1983) Serial master: the polling goes on after a read of the device detection that the device does not answer. It stopped until the restart of the instance
- (@Schimi1983) Serial master, RTU over TCP: an answer to a read of the device detection that comes after its timeout is no longer taken for the answer to the next request. The next request waits for it for up to 500 ms
- (@Schimi1983) Serial slave: a request that the serial port delivers in several pieces is answered. It was thrown away if the first piece had 4 or 5 bytes (4 to 6 for FC15 and FC16)
- (@Schimi1983) A value without a number (`null`, an empty text, a text that does not start with a number) is no longer written to a coil or a numeric holding register as 0: it is reported in the log and nothing is sent. `true` and `false` are written as 1 and 0
- (@Schimi1983) A text (`string`, `stringle`) that is longer than its registers no longer overwrites the registers behind it: it is cut, with a warning
- (@Schimi1983) The cyclic write no longer undoes a write that was not read back yet
- (@GermanBluefox) The cyclic write no longer undoes a write that got lost and was sent again ("Write retries")
- (@Schimi1983) A write the device rejects, or a value that does not fit into the register, no longer closes the connection. Nothing was read then until the reconnect delay (60 s by default) was over

### 7.15.0 (2026-12-19)
- (@GermanBluefox, @Schimi1983) Which device answers (issue #45): any answer of a device counts, also an exception, but not a timeout or the gateway exceptions 0x0A/0x0B. With several device IDs every device gets the state `info.devices.<id>.connected`, and `info.connection` is `false` only if no device answered in the cycle. So a device behind a gateway that is off, or one that only times out with `keepConnectionOnTimeout`, is visible and no longer only in the warnings of its blocks. One warning when a device stops answering, one info when it answers again
- (@GermanBluefox) RTU (serial, RTU over TCP): an exception response of the device rejects the request at once, as over TCP. It was dropped and logged as an error, so the request waited for its timeout, an ILLEGAL DATA ADDRESS looked like a device that does not answer, and the function code fallback of writes never saw ILLEGAL FUNCTION
- (@GermanBluefox) The count of failed register types per poll ("Some register types failed but continuing") and the restart after many poll errors are removed: since 7.10.0 a failed block is logged and skipped, so they no longer decided anything
- (@arnolde) New parameter `strictUnitId` (TCP slave and proxy): the built-in TCP server silently discards frames for unit IDs that it does not serve, without an exception response or a warning. For transparent RTU-to-TCP gateways on shared RS485 buses, which also forward frames of other devices (ioBroker.modbus issue #813). Off by default
- (@LoPromise, @GermanBluefox) Every Modbus frame on the wire is logged at log level `silly` with what it means (function code, address, quantity or value, exception code), the unit and the raw bytes: `[modbus REQ]`, `[modbus RSP]` and `[modbus ERR]`, for the slave `[modbus slave REQ]` and `[modbus slave RSP]`. For all transports (TCP, TLS, UDP, RTU over TCP, serial), master and slave

### 7.14.0 (2026-12-06)
- (@GermanBluefox) New register types `doublesw` (double with the four registers in reverse order: GH EF CD AB) and `doublesb` (double with the two bytes of each register swapped: BA DC FE HG), like `floatsw`/`floatsb` for 32-bit (ioBroker.modbus issue #351)

### 7.13.1 (2026-12-06)
- (@Schimi1983) A formula of a register is prepared once and not again on every poll, which takes less time per poll. A formula with an error is reported once in the log and not on every poll
- (@Schimi1983) The states of the adapter itself get official roles: `info.pollTime`, `info.adapterStarts` and the read counters under `readNotify` get the role `value`. `info.adapterStarts` is read-only, as only the adapter counts it

### 7.13.0 (2026-12-05)
- (@Schimi1983) "Write interval" is kept between all writes. It was kept only between writes that were already waiting: a write that came after the others were done was sent at once, and one that came while another write was on the way was sent at the same time
- (@GermanBluefox) Function code for writes of holding registers per register (ioBroker.modbus issue #811): `wfc` = `6` or `16` overrides the instance settings for this register. The template TSV files of holding registers may have the column `wfc`
- (@GermanBluefox) New parameter `writeFcFallback` (master, off by default): a write of a holding register without `wfc` that times out or is answered with `ILLEGAL FUNCTION` is sent once more with the other function code (FC6 <-> FC16). If that works, the register is written with it until the restart, and the log names the `wfc` to set
- (@GermanBluefox) FC6 writes every register of a value that is longer than one register (`doNotUseWriteMultipleRegisters`). Only the first register of a 32-bit value was written, and only half of the registers of a longer one

### 7.12.2 (2026-12-05)
- (@Schimi1983) "Max address gap to combine" splits the read blocks also before a long register (e.g. a string). The gap was bridged, the block read registers that are not configured, and a device that does not have them rejected the whole block ("Illegal data address")

### 7.12.1 (2026-11-23)
- (@Schimi1983) A coil or holding register that is not polled keeps the written value after a write. The state was acknowledged with `null`, and a cyclic write of such a register stopped after the first write

### 7.12.0 (2026-11-19)
- (@LoPromise) New parameters `readRetryCount`, `writeRetryCount` and `retryInterval` (master): a failed block read or write is re-sent when it fails with a timeout or connection loss, so one silent device does not drop the whole polling cycle. `readRetryCount` / `writeRetryCount` = number of retries per read / write (default 0 = off), clamped to 0..3; `retryInterval` = delay in ms between resends (default 100). Each retry is logged as `[retry/k/N] ...`; only timeouts and dropped connections are retried - a Modbus exception or an invalid/incomplete response is a definitive answer. Off by default

### 7.11.1 (2026-11-18)
- (@LoPromise) When the connection closes, the pending and queued requests are rejected with `connection closed` at once instead of staying open

### 7.11.0 (2026-11-13)
- (@GermanBluefox) `readHoldingRegisters` and `readInputRegisters` of the client accept `{ timeout, probe }`: a probe (e.g. of the device detection of ioBroker.modbus) has its own timeout, and a timeout fails only this request - the connection stays open and no reconnect is triggered

### 7.10.1 (2026-11-12)
- (@GermanBluefox) Cyclic write (`cw`) of holding registers works again: the register was looked up with a wrong ID, so no value was written - neither for polled nor for not polled registers (ioBroker.modbus issue #771)

### 7.10.0 (2026-11-12)
- (@GermanBluefox) New parameter `keepConnectionOnTimeout` (TCP, SSL, UDP master): a timeout fails only its request, the connection stays open - for gateways with several devices behind them, where one device does not answer for a while (ioBroker.modbus issue #832). A late answer is dropped by its transaction ID. The connection is still closed on a socket error and when no device answers anymore. Off by default, no effect together with `ignoreTransactionId`
- (@GermanBluefox) An error while decoding a response fails the request instead of leaving it without an answer: before, the poll waited forever and the master stopped polling (ioBroker.modbus issue #831)
- (@GermanBluefox) Characters that are forbidden in object IDs (e.g. the dash `–` or `°` of a copied data sheet) are replaced by `_` in the state ID. Before, the object and the state got different IDs and the values were written to a state without object (modbus-templates issue #58)

### 7.9.0 (2026-11-08)
- (@MMeinhardt1) New parameter `padAddressInId`: pads the address in the state ID with zeros to 5 digits (`00011_Name` instead of `11_Name`), so the IDs sort numerically (issue #317). Off by default. Changing it renames the state IDs, so the old objects and their settings are removed

### 7.8.1 (2026-10-23)
- (@GermanBluefox) A response is taken only for the request it belongs to (issue #829): the TCP, SSL and UDP clients drop a frame with another transaction ID, the RTU clients one from another unit, and every client one with another function code. Before, a stale or duplicated answer - e.g. in the first poll cycle on a fresh connection - shifted every following response by one request, so the registers of another block were stored (e.g. a battery power of -4.1e27)
- (@GermanBluefox) New parameter `ignoreTransactionId` (TCP, SSL, UDP master): accepts a response with any transaction ID, for devices that do not echo the one of the request. Off by default
- (@GermanBluefox) A read must return exactly the requested number of registers or bits. A shorter response now discards the whole block with a warning, instead of storing the registers that fit (issues #502/#581/#829)
- (@GermanBluefox) The debug check whether a scale factor is read in the same block as its value compared the alias address with the read address and always failed when aliases are used
- (@GermanBluefox) A failed block read logs the error message instead of `{}`

### 7.8.0 (2026-09-25)
- (@GermanBluefox) The library reports the exclusive resources an instance really occupies to js-controller 8, which keeps a per-host registry of them (`system.host.<name>.usedResources`): the serial port of a master or slave in RTU mode, and the TCP port a slave or the proxy listens on - taken from the running server, so a configured port 0 is reported as the one that was really bound. A master over TCP, UDP or SSL reports nothing: that endpoint belongs to the device on the other side. Before a port is opened, the log names the instance that has already declared it. The adapter using the library has to set `"declareUsedResources": true` in the `common` part of its io-package.json; without it, and on an older js-controller, nothing is sent
- (@GermanBluefox) `ModbusServerTcp` emits `listening` with the bound address once its server is up (`connection` stays what it was: one connected master)

### 7.7.3 (2026-09-20)
- (@GermanBluefox) A failed request now names itself in the log (ioBroker.modbus issue #811). A device that did not answer produced `Error: undefined` / `Request timed out.` / `Cannot write value 80: Error: timeout` - neither the register, nor the function code, nor the device ID, nor the expired timeout was visible anywhere
- (@GermanBluefox) The timeout message is now `Request timed out after 5000 ms: FC16 write multiple registers, address 6609, quantity 1, unit 1`, and the `trashCurrentRequest` event carries that description instead of being emitted without a payload
- (@GermanBluefox) Every function code rejected its promise with `new Error(err.message)`, which threw the exception code, the timeout and the request away. The rejection now reads `timeout after 5000 ms - FC6 write single register, address 6609, value 0x0050, unit 7` or `ILLEGAL DATA ADDRESS - exception 0x02 - FC3 read holding registers, ...`, so the adapter log shows what failed
- (@GermanBluefox) The write error of the master names the state, the device ID, the register type and the address; the socket and poll errors no longer print `{}`, which is what `JSON.stringify` returns for an `Error`
- (@GermanBluefox) `Client in error state` names the endpoint of the connection
- (@GermanBluefox) Added tests for the request description, the error formatting and the diagnostics of a timeout and an exception response

### 7.7.2 (2026-09-20)
- (@GermanBluefox) Fixed the proxy/slave server ignoring the Modbus unit ID of a request (ioBroker.modbus issue #813): the built-in server served the register buffers of the FIRST device only, so with "Multi device IDs" every unit ID answered with the data of that device. Identical devices share their register map, so the polled values of all device IDs overwrote each other and a client write for unit 2 was applied to the state of device 1
- (@GermanBluefox) The server now keeps one register space per device ID and routes every request by its unit ID. A single configured device still answers every unit ID, because many Modbus TCP clients send 0 or 255; with several devices 0 and 255 address the default device ID and an unknown unit ID is answered with exception 0x0B (gateway target device failed to respond) instead of foreign data
- (@GermanBluefox) The RTU slave answers all configured device IDs, not only the default one
- (@GermanBluefox) Added regression tests for the unit ID routing of reads, writes and unknown units

### 7.7.1 (2026-08-27)
- (@nobl) Fixed stale and overlapping polling cycles after a reconnect (ioBroker.modbus issue #595): a block read error was logged and swallowed, so the polling loop kept running after the request timeout had already trashed the socket and cleared the request FIFO. The next register request was queued after that cleanup and was therefore sent on the reconnected socket, before the fresh cycle started by the `connect` handler — two polling cycles then ran in parallel. A pending reconnect, a lost connection or a stopping master now aborts the remaining blocks, register types and device IDs of the running cycle
- (@GermanBluefox) Limited that abort to connection failures: a plain Modbus exception response (illegal data address, illegal function, device busy) leaves the socket intact, so the remaining blocks of that register type are read as before. Otherwise a single register the device rejects would have permanently hidden every block behind it, because the block order is fixed
- (@GermanBluefox) Fixed a second source of stale requests: the block loops only checked `connected`, which is still `true` while a reconnect is pending. A connection that died during the wait between two blocks therefore queued the next request into the already cleared FIFO
- (@GermanBluefox) A pending reconnect timer is now cancelled when the client reports `connect`, so the timer of the deliberately dropped socket cannot tear the fresh connection down again
- (@GermanBluefox) Added a regression test for the polling of the remaining blocks after a device rejects one of them with an exception response

### 7.7.0 (2026-08-14)
- (@johannes-lode) **Changed values for 64-bit registers:** fixed the encoding and decoding of `int64be`/`int64le`/`uint64be`/`uint64le`. Writing built the high word with `value >> 32`, but JavaScript masks the shift count modulo 32, so both 32-bit words received the low word (12000 was written as `00002ee000002ee0` and read back as 51539607564000) and every negative value or value `>= 2^31` threw a `RangeError`, leaving the register unwritten. Decoding negatives used `high * 2^32 - low`, which is not two's complement. Both directions now go through `readBigInt64…`/`writeBigInt64…`. Setups that use a 64-bit register with negative values or a non-zero high word will read different — now correct — values after the update
- (@johannes-lode) Added the register types `int64bestr`/`int64lestr`/`uint64bestr`/`uint64lestr`, which carry the exact 64-bit value as a decimal string and keep the precision that a JavaScript number loses above 2^53. They occupy 4 registers like their numeric counterparts and are not scaled with factor/offset (see "Exact 64-bit values")
- (@johannes-lode) Fixed writing negative values to `int8be`/`int8le` registers: the codec masked the value to 0…255 and then called `writeInt8`, which rejects that range and threw a `RangeError` (caught by the slave, so the register was silently left unwritten). Negative int8 values are now written correctly
- (@johannes-lode) Added the register types `signExtendedInt8be`/`signExtendedInt8le`, which sign-extend a signed int8 into the full 16-bit register so a foreign master that reads it as int16 gets the signed value directly (see "Signed int8 in 16-bit registers")
- (@johannes-lode) Fixed the slave write-back of a single register (FC6): the internal value array is byte-indexed, but the register index was used unscaled, so a client write to register N overwrote the bytes of register N/2 — the written register kept its old value and a neighbouring one was corrupted. Both only became visible once the served buffer was refreshed from the internal array
- (@johannes-lode) Fixed the slave write-back of multiple registers (FC16): the source bytes were taken from the start of the written block instead of each register's own position, so every mapped register of a multi-register write received a copy of the first register's bytes
- (@johannes-lode) Removed the artificial 100 ms `responseDelay` of the TCP slave server: it was applied per request and, together with the shared request queue, serialized all connections to roughly 10 requests per second in total, which caused head-of-line blocking and master timeouts as soon as more than one master polled. The serial slave keeps its delay (it needs the line turnaround)
- (@johannes-lode) Fixed the list of connected clients in slave mode: `socket.address()` returns the LOCAL address of an accepted socket, so `info.connection` reported the server's own bind address instead of the connected masters — the peer address is now used and duplicates are removed. Sockets are also removed on `close` instead of `end`, so a connection that dies without a clean FIN (RST, cable or VPN drop) no longer stays in the list forever, and the list no longer contains the client that is currently disconnecting
- (@johannes-lode) Added read notifications for slave mode (`notifyOnReadCoils`, `notifyOnReadDisInputs`, `notifyOnReadInputRegs`, `notifyOnReadHoldingRegs`, `notifyOnReadExpire`): a counter state under `readNotify.<register id>` is incremented whenever a master reads that register, so an adapter can react to read access — watchdog on the master, access analysis, read-triggered logic. With `notifyOnReadExpire` the states expire after N seconds without a read. The counter is held in memory and restarts at 1 after an adapter restart (see "Read notifications")
- (@johannes-lode) Added `info.adapterStarts` in slave mode: a counter incremented on every adapter start, so a script can distinguish the in-memory reset of the read-notification counters from an anomaly
- (@GermanBluefox) Added the missing `signExtendedInt8be`/`signExtendedInt8le` entries to the register length table (one register each)
- (@GermanBluefox) Added tests for the register codec (64-bit, the `…str` types and signed int8) and a loopback test for the slave write-back and read-notification paths

### 7.6.0 (2026-07-03)
- (@GermanBluefox) Added Modbus/UDP master support (issue #222): a new `'udp'` connection type served by a UDP datagram transport that reuses the Modbus/TCP MBAP framing (one datagram per request/response)

### 7.5.3 (2026-07-03)
- (@GermanBluefox) Fixed a log flood when a device answers a combined read block with fewer registers than requested (issue #502): the short response is now reported with a single clear warning and the registers that were actually returned are still stored, instead of throwing `The value of "offset" is out of range` once per register

### 7.5.2 (2026-07-03)
- (@GermanBluefox) Added a configurable address-gap tolerance for read blocks (issue #581): the new `maxGap` parameter controls how large an address gap may be bridged when combining registers into one read request; set it to 0 to read only contiguous configured registers, so devices that reject non-existent addresses in a gap no longer fail the whole block

### 7.5.1 (2026-07-03)
- (@GermanBluefox) Added per-device timeout and wait time (issue #605): a master with `multiDeviceId` can define an individual request timeout and inter-request wait time per Modbus device/unit ID (`deviceTimeouts`), overriding the global values for slow devices
- (@GermanBluefox) Fixed the TCP/SSL master not recovering after a communication loss (issue #594): the receive buffer is now cleared and the socket recreated on every reconnect, so a frame that was cut off by the disconnect can no longer desync the parser and permanently break polling. SSL reconnect (which never recreated its socket) now works at all
- (@GermanBluefox) Fixed cyclic write of non-polled holding registers in immediate-write mode (`maxBlock < 2`): CW-only registers are now written every poll cycle instead of being silently skipped (follow-up to issue #771)

### 7.5.0 (2026-07-02)
- (@GermanBluefox) Added a proxy mode (issue #775): a master instance can additionally serve its polled data as a Modbus TCP slave and forward client writes back to the device (`proxy`/`proxyBind`/`proxyPort`)

### 7.4.2 (2026-07-02)
- (@GermanBluefox) Fixed `Put.floatle()` to write a valid IEEE-754 little-endian float and to stop dropping data written after it
- (@GermanBluefox) Added unit tests for the Modbus packet builder (`Put`) and the CRC-16/MODBUS checksum

### 7.4.1 (2026-07-01)
- (@johannes-lode) Fixed FC1 coil reads returning stale data: the slave now refreshes the coil buffer before responding (event name matched the listener)
- (@johannes-lode) Fixed the TCP slave crashing on server listen errors (e.g. address already in use or privileged port without permission); such errors are now logged instead
- (@johannes-lode) Fixed coil/discrete-input reads being written to the wrong buffer bit for start addresses other than 0
- (@johannes-lode) Fixed the coil/discrete-input buffer size when the highest address is a multiple of 8 (`ceil(addressHigh / 8)`)

### 7.4.0 (2026-06-27)
- (@GermanBluefox) Allowed distinguishing two identical USB chips (same vendor/product, no serial number) by their physical USB port: device IDs now fall back to `/dev/serial/by-path` on Linux and to the pnpId/location elsewhere, and the dropdown label shows that location. Legacy `vendor:product:serial` IDs keep working.

### 7.3.0 (2026-05-29)
- (@GermanBluefox) Added selection of the serial device by its stable USB ID (vendor/product/serial) via the new `listUartDevices` message and `selectBy`/`comDeviceId` parameters

### 7.2.6 (2026-04-13)
- (@GermanBluefox) Corrected room definition for the first register

### 7.2.5 (2026-04-13)
- (@GermanBluefox) Added "ttyADM***" to the list of possible serial ports
- (@GermanBluefox) Write cyclic values even if they are not polled

### 7.2.1 (2026-04-12)
- (@GermanBluefox) Corrected potential errors
- (@GermanBluefox) Added sanity check for the configuration

### 7.0.25 (2026-02-16)
- (@GermanBluefox) Disable logging of request timeout if `disableLogging` parameter is set to true

### 7.0.24 (2026-02-15)
- (@GermanBluefox) Corrected the reading of registers
- (@GermanBluefox) Corrected the type of `info.connection`

### 7.0.23 (2025-12-02)
- (@GermanBluefox) Corrected parsing of TSV files

### 7.0.22 (2025-11-23)

- (@GermanBluefox) Updated packages

### 7.0.20 (2025-10-08)

- (@GermanBluefox) Corrected serial communication

### 7.0.19 (2025-10-08)

- (@GermanBluefox) Added `onBeforeReady` method to do something before adapter starts

### 7.0.17 (2025-10-07)

- (@GermanBluefox) Added `host` parameter for master connection

### 7.0.13 (2025-10-07)

- (@GermanBluefox) Added `removeUnderscorePrefix` parameter
- (@GermanBluefox) Added `noRegisterTypeInName` parameter
- (@GermanBluefox) Allowed to set a custom channel name

### 7.0.5 (2025-10-06)

- (bluefox) initial commit

## License

The MIT License (MIT)

Copyright (c) 2015-2026 Bluefox <dogafox@gmail.com>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
