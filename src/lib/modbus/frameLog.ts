/**
 * Low-level Modbus frame logging for debugging wire traffic.
 *
 * Every frame a transport sends or receives is logged at `silly` level with a human-readable
 * interpretation: a REQ / RSP / ERR tag, function code, address and quantity or value (or the exception
 * code), the unit and the raw bytes. Nothing is logged below `silly`, so normal logs stay as they are.
 *
 * The text is built for every frame and the logger drops it below `silly` (about 1 to 2 µs per frame).
 * The level is not checked here: `log.level` is set when the logger is created and does not follow a
 * change of the log level at runtime (state `logLevel` of the instance), so a check would hide the frames
 * exactly when someone switches to `silly` for a moment to look at them.
 */
import crc16modbus from '../crc16modbus';
import { EXCEPTION_MESSAGES, FUNCTION_NAMES } from './names';

/** The bytes 0..255 as two lowercase hex digits */
const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));

/** Hex dump of a buffer as space-separated lowercase bytes, e.g. `00 03 00 00` */
function toHex(buf: Buffer): string {
    let text = '';
    for (let i = 0; i < buf.length; i++) {
        text += i ? ` ${HEX[buf[i]]}` : HEX[buf[i]];
    }
    return text;
}

/** One line interpretation of a PDU (function code + data) of a request or a response */
export function describePdu(pdu: Buffer, isResponse: boolean): string {
    if (pdu.length < 1) {
        return '(empty PDU)';
    }
    const fc = pdu.readUInt8(0);

    // Exception response: the function code with its high bit set, followed by the exception code
    if (isResponse && (fc & 0x80) !== 0) {
        const baseFc = fc & 0x7f;
        const name = FUNCTION_NAMES[baseFc] ? ` ${FUNCTION_NAMES[baseFc]}` : '';
        if (pdu.length < 2) {
            return `FC${baseFc}${name} EXCEPTION without exception code`;
        }
        const code = pdu.readUInt8(1);
        const msg = EXCEPTION_MESSAGES[code];
        return `FC${baseFc}${name} EXCEPTION 0x${code.toString(16).padStart(2, '0')}${msg ? ` (${msg})` : ''}`;
    }

    const name = FUNCTION_NAMES[fc] ? ` ${FUNCTION_NAMES[fc]}` : '';

    // Read requests FC1-4: [fc][addr hi lo][qty hi lo]
    if (!isResponse && fc >= 1 && fc <= 4 && pdu.length >= 5) {
        return `FC${fc}${name}, address ${pdu.readUInt16BE(1)}, quantity ${pdu.readUInt16BE(3)}`;
    }
    // Read responses FC1-4: [fc][byte count][data...]
    if (isResponse && fc >= 1 && fc <= 4 && pdu.length >= 2) {
        return `FC${fc}${name} OK, ${pdu.readUInt8(1)} data byte(s)`;
    }
    // Write single FC5/6: request and response have the same shape [fc][addr hi lo][value hi lo]
    if ((fc === 5 || fc === 6) && pdu.length >= 5) {
        return `FC${fc}${name}, address ${pdu.readUInt16BE(1)}, value 0x${pdu.readUInt16BE(3).toString(16).padStart(4, '0')}`;
    }
    // Write multiple FC15/16: request [fc][addr][qty][byte count][data...], response [fc][addr][qty]
    if ((fc === 15 || fc === 16) && pdu.length >= 5) {
        return `FC${fc}${name}, address ${pdu.readUInt16BE(1)}, quantity ${pdu.readUInt16BE(3)}`;
    }

    // Unknown function code or unexpected shape: report what we can
    return `FC${fc}${name} (${pdu.length}-byte PDU)`;
}

/** Minimal logger shape: anything with a `silly()` method (ioBroker.Logger qualifies) */
type SillyLogger = { silly?: (message: string) => void };

/** How a frame is built and who logs it */
export interface FrameLogOptions {
    /** RTU frame `[unit][PDU][CRC lo hi]` (serial, RTU over TCP) instead of MBAP header + PDU (TCP, TLS, UDP) */
    rtu?: boolean;
    /** Logged by the slave: it receives the request and sends the response. The tag gets `slave` */
    slave?: boolean;
}

/**
 * Log one raw Modbus frame at `silly` level with a REQ / RSP / ERR tag and a human-readable
 * interpretation. No-op when the logger has no `silly` method (e.g. minimal test fakes), so it is
 * safe to call unconditionally.
 *
 * @param log the logger of the transport
 * @param kind `req` for a request, `rsp` for a response (`ERR` is used for an exception response)
 * @param frame the complete frame as it is on the wire
 * @param options framing and side, see {@link FrameLogOptions}
 */
export function logFrame(log: SillyLogger, kind: 'req' | 'rsp', frame: Buffer, options?: FrameLogOptions): void {
    if (typeof log.silly !== 'function') {
        return;
    }
    const isResponse = kind === 'rsp';
    const side = options?.slave ? 'modbus slave' : 'modbus';
    const rtu = !!options?.rtu;

    // Too short for the header (MBAP: 7 bytes) or for unit and CRC (RTU: 1 + 2 bytes): just dump the bytes
    if (frame.length < (rtu ? 4 : 7)) {
        log.silly(`[${side} ${isResponse ? 'RSP' : 'REQ'}] (short frame, ${frame.length} byte(s)) :: ${toHex(frame)}`);
        return;
    }

    let pdu: Buffer;
    let details: string;
    if (rtu) {
        pdu = frame.subarray(1, frame.length - 2);
        // The CRC over the whole frame, its own two bytes included, is 0 for an intact frame
        details = `unit ${frame.readUInt8(0)}${crc16modbus(frame) ? ', wrong CRC' : ''}`;
    } else {
        const len = frame.readUInt16BE(4); // counts unit ID + PDU
        pdu = frame.subarray(7, Math.min(frame.length, 6 + len));
        details = `txn 0x${frame.readUInt16BE(0).toString(16).padStart(4, '0')} unit ${frame.readUInt8(6)}`;
    }

    const isException = isResponse && pdu.length >= 1 && (pdu.readUInt8(0) & 0x80) !== 0;
    const tag = isResponse ? (isException ? 'ERR' : 'RSP') : 'REQ';

    log.silly(`[${side} ${tag}] ${describePdu(pdu, isResponse)} (${details}) :: ${toHex(frame)}`);
}
