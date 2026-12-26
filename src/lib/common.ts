import type { RegisterEntryType } from '../types';

/**
 * Register types whose value is carried as a text string at the ioBroker state boundary and is
 * therefore never scaled with factor/offset/round. Includes the variable-length string types and
 * the fixed-length 64-bit integer types rendered as decimal strings (int64*str/uint64*str), which
 * preserve the full 64-bit range beyond 2^53.
 */
export const stringRegisterTypes: RegisterEntryType[] = [
    'string',
    'stringle',
    'string16',
    'string16le',
    'rawhex',
    'int64bestr',
    'int64lestr',
    'uint64bestr',
    'uint64lestr',
];

/**
 * Subset of {@link stringRegisterTypes} whose length is user-defined (variable). The *str types are
 * excluded here because they occupy a fixed 4 registers (8 bytes) like their numeric counterparts.
 */
export const variableLengthStringTypes: RegisterEntryType[] = [
    'string',
    'stringle',
    'string16',
    'string16le',
    'rawhex',
];

/**
 * Readable one line form of the errors that travel through the Modbus stack.
 *
 * `JSON.stringify` was used for them, which prints `{}` for an `Error` instance and left the adapter
 * log with messages like `Error: undefined` (issue #811). Handles `Error`s, the plain objects of the
 * request callbacks (`message`/`exceptionCode`/`timeout`/`request`) and socket errors (`code`).
 */
export function formatError(err: unknown): string {
    if (!err) {
        return 'unknown error';
    }
    if (typeof err === 'string') {
        return err;
    }

    const e = err as {
        message?: string;
        code?: string;
        address?: string;
        port?: number;
        exceptionCode?: number;
        timeout?: number;
        request?: string;
    };
    const parts: string[] = [];

    if (e.message) {
        parts.push(e.message);
    }
    if (e.code && !e.message?.includes(e.code)) {
        parts.push(e.code);
    }
    if (e.address) {
        parts.push(`${e.address}${e.port ? `:${e.port}` : ''}`);
    }
    if (e.exceptionCode !== undefined && !e.message?.includes('exception')) {
        parts.push(`exception 0x${e.exceptionCode.toString(16).padStart(2, '0')}`);
    }
    if (e.request && !e.message?.includes(e.request)) {
        parts.push(e.request);
    }

    return parts.length ? parts.join(' - ') : JSON.stringify(err);
}

/**
 * Register types that carry a floating point number. A value written to them is not rounded to an
 * integer after factor/offset are taken away.
 */
export const floatRegisterTypes: RegisterEntryType[] = [
    'floatbe',
    'floatle',
    'floatsw',
    'floatsb',
    'doublebe',
    'doublele',
    'doublesw',
    'doublesb',
];

/**
 * Order of the 8 bytes of a double on the wire, as indexes into its big-endian form ABCDEFGH.
 * Both orders are their own inverse, so the same table converts in both directions.
 * - `doublesw`: the four registers in reverse order, each register big-endian: GH EF CD AB
 * - `doublesb`: the registers in big-endian order, the two bytes of each register swapped: BA DC FE HG
 */
const DOUBLE_BYTE_ORDER: Record<'doublesw' | 'doublesb', number[]> = {
    doublesw: [6, 7, 4, 5, 2, 3, 0, 1],
    doublesb: [1, 0, 3, 2, 5, 4, 7, 6],
};

/** Reorder 8 bytes of a double between the wire order of `type` and big-endian (both directions). */
function reorderDouble(type: 'doublesw' | 'doublesb', source: Buffer, offset: number): Buffer {
    const result = Buffer.alloc(8);
    DOUBLE_BYTE_ORDER[type].forEach((from, to) => (result[to] = source[offset + from]));
    return result;
}

export function extractValue(type: RegisterEntryType, len: number, buffer: Buffer, offset: number): string | number {
    let buf: Buffer;
    let _len: number;
    let str = '';

    switch (type) {
        case 'uint8be':
            return buffer.readUInt8(offset * 2 + 1);
        case 'uint8le':
            return buffer.readUInt8(offset * 2);
        case 'int8be':
            return buffer.readInt8(offset * 2 + 1);
        case 'int8le':
            return buffer.readInt8(offset * 2);
        // Read only the relevant 8 bits (robust: some counterparts leave garbage in the pad byte).
        case 'signExtendedInt8be':
            return buffer.readInt8(offset * 2 + 1);
        case 'signExtendedInt8le':
            return buffer.readInt8(offset * 2);
        case 'uint16be':
            return buffer.readUInt16BE(offset * 2);
        case 'uint16le':
            return buffer.readUInt16LE(offset * 2);
        case 'int16be':
            return buffer.readInt16BE(offset * 2);
        case 'int16le':
            return buffer.readInt16LE(offset * 2);
        case 'uint32be':
            return buffer.readUInt32BE(offset * 2);
        case 'uint32le':
            return buffer.readUInt32LE(offset * 2);
        case 'uint32sw':
            buf = Buffer.alloc(4);
            buf[0] = buffer[offset * 2 + 2];
            buf[1] = buffer[offset * 2 + 3];
            buf[2] = buffer[offset * 2 + 0];
            buf[3] = buffer[offset * 2 + 1];
            return buf.readUInt32BE(0);
        case 'uint32sb':
            buf = Buffer.alloc(4);
            buf[0] = buffer[offset * 2 + 1];
            buf[1] = buffer[offset * 2 + 0];
            buf[2] = buffer[offset * 2 + 3];
            buf[3] = buffer[offset * 2 + 2];
            return buf.readUInt32BE(0);
        case 'int32be':
            return buffer.readInt32BE(offset * 2);
        case 'int32le':
            return buffer.readInt32LE(offset * 2);
        case 'int32sw':
            buf = Buffer.alloc(4);
            buf[0] = buffer[offset * 2 + 2];
            buf[1] = buffer[offset * 2 + 3];
            buf[2] = buffer[offset * 2 + 0];
            buf[3] = buffer[offset * 2 + 1];
            return buf.readInt32BE(0);
        case 'int32sb':
            buf = Buffer.alloc(4);
            buf[0] = buffer[offset * 2 + 1];
            buf[1] = buffer[offset * 2 + 0];
            buf[2] = buffer[offset * 2 + 3];
            buf[3] = buffer[offset * 2 + 2];
            return buf.readInt32BE(0);
        case 'uint64be':
            // Decode via BigInt to handle the full 64-bit range and correct two's-complement.
            // Number() caps exactness at 2^53 (documented); the *str variants avoid that loss.
            return Number(buffer.readBigUInt64BE(offset * 2));
        case 'uint64le':
            return Number(buffer.readBigUInt64LE(offset * 2));
        case 'int64be':
            return Number(buffer.readBigInt64BE(offset * 2));
        case 'int64le':
            return Number(buffer.readBigInt64LE(offset * 2));
        // Exact 64-bit as a decimal string: BigInt avoids the 2^53 precision loss of Number.
        case 'uint64bestr':
            return buffer.readBigUInt64BE(offset * 2).toString();
        case 'uint64lestr':
            return buffer.readBigUInt64LE(offset * 2).toString();
        case 'int64bestr':
            return buffer.readBigInt64BE(offset * 2).toString();
        case 'int64lestr':
            return buffer.readBigInt64LE(offset * 2).toString();

        case 'floatbe':
            return buffer.readFloatBE(offset * 2);
        case 'floatle':
            return buffer.readFloatLE(offset * 2);
        case 'floatsw':
            buf = Buffer.alloc(4);
            buf[0] = buffer[offset * 2 + 2];
            buf[1] = buffer[offset * 2 + 3];
            buf[2] = buffer[offset * 2 + 0];
            buf[3] = buffer[offset * 2 + 1];
            return buf.readFloatBE(0);
        case 'floatsb':
            buf = Buffer.alloc(4);
            buf[0] = buffer[offset * 2 + 1];
            buf[1] = buffer[offset * 2 + 0];
            buf[2] = buffer[offset * 2 + 3];
            buf[3] = buffer[offset * 2 + 2];
            return buf.readFloatBE(0);
        case 'doublebe':
            return buffer.readDoubleBE(offset * 2);
        case 'doublele':
            return buffer.readDoubleLE(offset * 2);
        case 'doublesw':
        case 'doublesb':
            return reorderDouble(type, buffer, offset * 2).readDoubleBE(0);
        case 'string':
            // find length
            _len = 0;
            while (buffer[offset * 2 + _len] && _len < len * 2) {
                _len++;
            }

            return buffer.toString('ascii', offset * 2, offset * 2 + _len);
        case 'stringle':
            // find length
            _len = 0;
            while (_len < len * 2) {
                if (buffer[offset * 2 + _len + 1]) {
                    str += String.fromCharCode(buffer[offset * 2 + _len + 1]);

                    if (buffer[offset * 2 + _len]) {
                        str += String.fromCharCode(buffer[offset * 2 + _len]);
                    } else {
                        break;
                    }
                } else {
                    break;
                }
                _len += 2;
            }
            return str;
        case 'string16':
        case 'string16le': {
            // find length
            _len = 0;
            const corr = type === 'string16' ? 1 : 0;
            while (_len < len * 2) {
                const pos = offset * 2 + _len;
                if (buffer[pos] || buffer[pos + 1]) {
                    str += String.fromCharCode(buffer[pos + corr] + (buffer[pos + (1 - corr)] << 8));
                } else {
                    break;
                }
                _len += 2;
            }
            return str;
        }
        case 'rawhex':
            // find length
            _len = 0;
            while (_len < len * 2) {
                str += buffer[offset * 2 + _len].toString(16).padStart(2, '0');
                _len += 1;
            }
            return str;
        default:
            throw new Error(`Invalid type: ${type}`);
    }
}

export function writeValue(type: RegisterEntryType, value: number | string, len?: number): Buffer {
    let a0;
    let a1;
    let a2;
    let buffer;
    let _len;

    switch (type) {
        case 'uint8be':
            buffer = Buffer.alloc(2);
            buffer[0] = 0;
            buffer.writeUInt8((value as number) & 0xff, 1);
            break;
        case 'uint8le':
            buffer = Buffer.alloc(2);
            buffer[1] = 0;
            buffer.writeUInt8((value as number) & 0xff, 0);
            break;
        case 'int8be':
            buffer = Buffer.alloc(2);
            buffer[0] = 0;
            // writeUInt8 (not writeInt8): value & 0xff yields 0…255, which is out of writeInt8's
            // -128…127 range and throws RangeError for negative values. The byte is already the
            // correct two's-complement representation; extractValue reads it back via readInt8.
            buffer.writeUInt8((value as number) & 0xff, 1);
            break;
        case 'int8le':
            buffer = Buffer.alloc(2);
            buffer[1] = 0;
            buffer.writeUInt8((value as number) & 0xff, 0);
            break;
        case 'signExtendedInt8be':
        case 'signExtendedInt8le': {
            // Signed int8 written into the full 16-bit register WITH sign extension into the pad byte
            // (int8be/int8le zero the pad byte instead). writeInt16BE/LE places the value byte at the
            // same position extractValue reads via readInt8, so the round-trip still yields -N.
            // Out-of-range values throw a RangeError (Node-style) so the existing try/catch in
            // Slave/Master logs the standard "Can not write value" warning and leaves the register
            // unwritten — consistent with the range handling of the other numeric types.
            const n = Number(value);
            if (n < -128 || n > 127) {
                throw new RangeError(
                    `The value of "value" is out of range. It must be >= -128 and <= 127. Received ${n}`,
                );
            }
            buffer = Buffer.alloc(2);
            if (type === 'signExtendedInt8be') {
                buffer.writeInt16BE(n, 0);
            } else {
                buffer.writeInt16LE(n, 0);
            }
            break;
        }
        case 'uint16be':
            buffer = Buffer.alloc(2);
            buffer.writeUInt16BE(value as number, 0);
            break;
        case 'uint16le':
            buffer = Buffer.alloc(2);
            buffer.writeUInt16LE(value as number, 0);
            break;
        case 'int16be':
            buffer = Buffer.alloc(2);
            buffer.writeInt16BE(value as number, 0);
            break;
        case 'int16le':
            buffer = Buffer.alloc(2);
            buffer.writeInt16LE(value as number, 0);
            break;
        case 'uint32be':
            buffer = Buffer.alloc(4);
            buffer.writeUInt32BE(value as number, 0);
            break;
        case 'uint32le':
            buffer = Buffer.alloc(4);
            buffer.writeUInt32LE(value as number, 0);
            break;
        case 'uint32sw':
            buffer = Buffer.alloc(4);
            buffer.writeUInt32BE(value as number, 0);
            a0 = buffer[0];
            a1 = buffer[1];
            buffer[0] = buffer[2];
            buffer[1] = buffer[3];
            buffer[2] = a0;
            buffer[3] = a1;
            break;
        case 'uint32sb':
            buffer = Buffer.alloc(4);
            buffer.writeUInt32BE(value as number, 0);
            a0 = buffer[0];
            a2 = buffer[2];
            buffer[0] = buffer[1];
            buffer[2] = buffer[3];
            buffer[1] = a0;
            buffer[3] = a2;
            break;
        case 'int32be':
            buffer = Buffer.alloc(4);
            buffer.writeInt32BE(value as number, 0);
            break;
        case 'int32le':
            buffer = Buffer.alloc(4);
            buffer.writeInt32LE(value as number, 0);
            break;
        case 'int32sw':
            buffer = Buffer.alloc(4);
            buffer.writeInt32BE(value as number, 0);
            a0 = buffer[0];
            a1 = buffer[1];
            buffer[0] = buffer[2];
            buffer[1] = buffer[3];
            buffer[2] = a0;
            buffer[3] = a1;
            break;
        case 'int32sb':
            buffer = Buffer.alloc(4);
            buffer.writeInt32BE(value as number, 0);
            a0 = buffer[0];
            a2 = buffer[2];
            buffer[0] = buffer[1];
            buffer[2] = buffer[3];
            buffer[1] = a0;
            buffer[3] = a2;
            break;
        // Encode via BigInt: JS `>> 32` masks the shift count modulo 32 (a no-op), which
        // duplicated the value into both 32-bit words. Math.trunc guards against non-integer input
        // (BigInt() throws on fractions); values are still limited to 2^53 on the Number-typed path.
        case 'uint64be':
            buffer = Buffer.alloc(8);
            buffer.writeBigUInt64BE(BigInt(Math.trunc(value as number)), 0);
            break;
        case 'uint64le':
            buffer = Buffer.alloc(8);
            buffer.writeBigUInt64LE(BigInt(Math.trunc(value as number)), 0);
            break;
        case 'int64be':
            buffer = Buffer.alloc(8);
            buffer.writeBigInt64BE(BigInt(Math.trunc(value as number)), 0);
            break;
        case 'int64le':
            buffer = Buffer.alloc(8);
            buffer.writeBigInt64LE(BigInt(Math.trunc(value as number)), 0);
            break;
        // Exact 64-bit from a decimal string; String() also accepts a number defensively.
        case 'uint64bestr':
            buffer = Buffer.alloc(8);
            buffer.writeBigUInt64BE(BigInt(String(value).trim()), 0);
            break;
        case 'uint64lestr':
            buffer = Buffer.alloc(8);
            buffer.writeBigUInt64LE(BigInt(String(value).trim()), 0);
            break;
        case 'int64bestr':
            buffer = Buffer.alloc(8);
            buffer.writeBigInt64BE(BigInt(String(value).trim()), 0);
            break;
        case 'int64lestr':
            buffer = Buffer.alloc(8);
            buffer.writeBigInt64LE(BigInt(String(value).trim()), 0);
            break;
        case 'floatbe':
            buffer = Buffer.alloc(4);
            buffer.writeFloatBE(value as number, 0);
            break;
        case 'floatle':
            buffer = Buffer.alloc(4);
            buffer.writeFloatLE(value as number, 0);
            break;
        case 'floatsw':
            buffer = Buffer.alloc(4);
            buffer.writeFloatBE(value as number, 0);
            a0 = buffer[0];
            a1 = buffer[1];
            buffer[0] = buffer[2];
            buffer[1] = buffer[3];
            buffer[2] = a0;
            buffer[3] = a1;
            break;
        case 'floatsb':
            buffer = Buffer.alloc(4);
            buffer.writeFloatBE(value as number, 0);
            a0 = buffer[0];
            a2 = buffer[2];
            buffer[0] = buffer[1];
            buffer[2] = buffer[3];
            buffer[1] = a0;
            buffer[3] = a2;
            break;
        case 'doublebe':
            buffer = Buffer.alloc(8);
            buffer.writeDoubleBE(value as number, 0);
            break;
        case 'doublele':
            buffer = Buffer.alloc(8);
            buffer.writeDoubleLE(value as number, 0);
            break;
        case 'doublesw':
        case 'doublesb':
            buffer = Buffer.alloc(8);
            buffer.writeDoubleBE(value as number, 0);
            buffer = reorderDouble(type, buffer, 0);
            break;
        case 'string':
            if (value === null) {
                value = 'null';
            }
            value = value.toString();
            _len = value.length + 1;
            if (_len % 2) {
                _len++;
            }
            if (len && _len > len * 2) {
                // only the registers of this value: a longer text would overwrite the registers behind it
                _len = len * 2;
            }
            buffer = Buffer.alloc(_len);
            buffer.write(value, 0, Math.min(value.length, _len), 'ascii');
            break;
        case 'stringle':
            if (value === null) {
                value = 'null';
            }
            value = value.toString();
            _len = value.length + 1;
            if (_len % 2) {
                _len++;
            }
            if (len && _len > len * 2) {
                // only the registers of this value: a longer text would overwrite the registers behind it
                _len = len * 2;
            }
            buffer = Buffer.alloc(_len);
            for (let b = 0; b < _len >> 1; b++) {
                buffer.writeInt16LE((value.charCodeAt(b * 2) << 8) | value.charCodeAt(b * 2 + 1), b << 1);
                if (b * 2 + 2 >= buffer.length) {
                    break;
                }
            }
            break;
        case 'string16':
        case 'string16le':
            if (value === null) {
                value = 'null';
            }
            value = value.toString();
            _len = value.length + 1;
            buffer = Buffer.alloc(len! * 2);
            for (let b = 0; b < _len && b < len!; b++) {
                buffer.writeInt16LE(value.charCodeAt(b) << (type === 'string16' ? 8 : 0), b * 2);
            }
            break;
        case 'rawhex': {
            if (value === null) {
                value = '';
            }
            value = value.toString();
            const _buffer = Buffer.from(value, 'hex');
            // fix length
            buffer = Buffer.alloc(len! * 2);
            _buffer.copy(buffer);
            break;
        }
        default:
            throw new Error(`Invalid type: ${type}`);
    }
    return buffer;
}
