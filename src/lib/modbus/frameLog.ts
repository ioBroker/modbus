/**
 * Low-level Modbus frame logging for debugging wire traffic.
 *
 * Emits every raw frame on the wire at `silly` log level, with a human-readable interpretation:
 * a REQ / RSP / ERR tag plus function code, address and quantity/value (or exception code). It is
 * gated purely by the instance log level - invisible unless an instance is set to `silly`, so it
 * never bloats normal logs. This is a diagnostic aid for fault-injection experiments; it adds no
 * runtime behaviour beyond logging.
 */

/** Function code names, mirroring the table in modbus-client-core.ts (kept local so this module stands alone). */
const FUNCTION_NAMES: { [fc: number]: string } = {
    1: 'read coils',
    2: 'read discrete inputs',
    3: 'read holding registers',
    4: 'read input registers',
    5: 'write single coil',
    6: 'write single register',
    15: 'write multiple coils',
    16: 'write multiple registers',
};

/** Modbus exception codes (see the protocol specification, section on exception responses). */
const EXCEPTION_MESSAGES: { [code: number]: string } = {
    0x01: 'ILLEGAL FUNCTION',
    0x02: 'ILLEGAL DATA ADDRESS',
    0x03: 'ILLEGAL DATA VALUE',
    0x04: 'SLAVE DEVICE FAILURE',
    0x05: 'ACKNOWLEDGE',
    0x06: 'SLAVE DEVICE BUSY',
    0x08: 'MEMORY PARITY ERROR',
    0x0a: 'GATEWAY PATH UNAVAILABLE',
    0x0b: 'GATEWAY TARGET DEVICE FAILED TO RESPOND',
};

/** Hex-dump a buffer as space-separated uppercase bytes, e.g. `00 03 00 00`. */
function toHex(buf: Buffer): string {
    return buf.toString('hex').match(/.{2}/g)?.join(' ') ?? '';
}

/** One-line interpretation of a PDU (function code + data), for either direction. */
function describePdu(pdu: Buffer, inbound: boolean): string {
    if (pdu.length < 1) {
        return '(empty PDU)';
    }
    const fc = pdu.readUInt8(0);

    // Exception response: the function code with its high bit set, followed by the exception code.
    if (inbound && (fc & 0x80) !== 0) {
        const baseFc = fc & ~0x80;
        const name = FUNCTION_NAMES[baseFc] ? ` ${FUNCTION_NAMES[baseFc]}` : '';
        const code = pdu.length >= 2 ? pdu.readUInt8(1) : -1;
        const msg = EXCEPTION_MESSAGES[code];
        return `FC${baseFc}${name} EXCEPTION 0x${code.toString(16).padStart(2, '0')}${msg ? ` (${msg})` : ''}`;
    }

    const name = FUNCTION_NAMES[fc] ? ` ${FUNCTION_NAMES[fc]}` : '';

    // Read requests (outbound) FC1-4: [fc][addr hi lo][qty hi lo]
    if (!inbound && fc >= 1 && fc <= 4 && pdu.length >= 5) {
        return `FC${fc}${name}, address ${pdu.readUInt16BE(1)}, quantity ${pdu.readUInt16BE(3)}`;
    }
    // Read responses (inbound) FC1-4: [fc][byte_count][data...]
    if (inbound && fc >= 1 && fc <= 4 && pdu.length >= 2) {
        return `FC${fc}${name} OK, ${pdu.readUInt8(1)} data byte(s)`;
    }
    // Write-single FC5/6 - request and response share the shape [fc][addr hi lo][value hi lo]
    if ((fc === 5 || fc === 6) && pdu.length >= 5) {
        return `FC${fc}${name}, address ${pdu.readUInt16BE(1)}, value 0x${pdu.readUInt16BE(3).toString(16).padStart(4, '0')}`;
    }
    // Write-multiple FC15/16: request [fc][addr][qty][byte_count]..., response [fc][addr][qty]
    if ((fc === 15 || fc === 16) && pdu.length >= 5) {
        return `FC${fc}${name}, address ${pdu.readUInt16BE(1)}, quantity ${pdu.readUInt16BE(3)}`;
    }

    // Unknown function code or unexpected shape - report what we can.
    return `FC${fc}${name} (${pdu.length}-byte PDU)`;
}

/** Minimal logger shape - anything with an optional `silly()` method (ioBroker.Logger qualifies). */
type SillyLogger = { silly?: (message: string) => void };

/**
 * Log one raw Modbus frame (MBAP header + PDU, as used by the TCP and UDP transports) at `silly`
 * level, with a REQ / RSP / ERR tag and a human-readable interpretation. No-op when the logger has
 * no `silly` method (e.g. minimal test fakes), so it is safe to call unconditionally.
 */
export function logFrame(log: SillyLogger, dir: 'send' | 'recv', frame: Buffer): void {
    const silly = log.silly;
    if (typeof silly !== 'function') {
        return;
    }

    // Too short to hold an MBAP header - just dump the bytes.
    if (frame.length < 7) {
        silly(`[modbus ${dir === 'send' ? 'REQ' : 'RSP'}] (short frame, ${frame.length} byte(s)) :: ${toHex(frame)}`);
        return;
    }

    const txnId = frame.readUInt16BE(0);
    const len = frame.readUInt16BE(4); // counts unit id + PDU
    const unitId = frame.readUInt8(6);
    const pduEnd = Math.min(frame.length, 6 + len);
    const pdu = frame.subarray(7, pduEnd);

    const inbound = dir === 'recv';
    const isException = inbound && pdu.length >= 1 && (pdu.readUInt8(0) & 0x80) !== 0;
    const tag = dir === 'send' ? 'REQ' : isException ? 'ERR' : 'RSP';

    silly(
        `[modbus ${tag}] ${describePdu(pdu, inbound)} (txn 0x${txnId.toString(16).padStart(4, '0')} unit ${unitId}) :: ${toHex(frame)}`,
    );
}
