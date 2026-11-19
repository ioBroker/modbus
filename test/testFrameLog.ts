/*
 * Unit tests for low-level raw Modbus frame logging (frameLog.logFrame).
 * Assertions use node:assert only (no chai).
 *
 * Run: npm test   (mocha + ts-node, see ../.mocharc.json)
 */
import assert from 'node:assert';
import { logFrame } from '../src/lib/modbus/frameLog';

/** Build an MBAP frame: [txn(2)][proto(2)][len(2)][unit(1)][pdu...] (as the TCP/UDP transports emit). */
function mbap(txnId: number, unitId: number, pdu: Buffer): Buffer {
    const len = 1 + pdu.length; // MBAP length counts unit id + PDU
    return Buffer.concat([
        Buffer.from([(txnId >> 8) & 0xff, txnId & 0xff]),
        Buffer.from([0x00, 0x00]),
        Buffer.from([(len >> 8) & 0xff, len & 0xff]),
        Buffer.from([unitId]),
        pdu,
    ]);
}

function capture() {
    const messages: string[] = [];
    const logger = { silly: (msg: string) => messages.push(msg) };
    return { logger, messages };
}

describe('frameLog.logFrame (raw frame logging at silly level)', () => {
    it('interprets a read request as REQ with address and quantity', () => {
        const { logger, messages } = capture();
        logFrame(logger, 'send', mbap(0x0003, 2, Buffer.from([0x03, 0x00, 0x00, 0x00, 0x02])));
        assert.strictEqual(messages.length, 1);
        assert.ok(
            messages[0].startsWith('[modbus REQ] FC3 read holding registers, address 0, quantity 2 (txn 0x0003 unit 2) :: '),
        );
    });

    it('interprets a normal response as RSP', () => {
        const { logger, messages } = capture();
        logFrame(logger, 'recv', mbap(0x0003, 2, Buffer.from([0x03, 0x04, 0x00, 0x0a, 0x00, 0x0b])));
        assert.ok(messages[0].startsWith('[modbus RSP] FC3 read holding registers OK, 4 data byte(s) (txn 0x0003 unit 2) :: '));
    });

    it('interprets an exception response as ERR with the exception code', () => {
        const { logger, messages } = capture();
        logFrame(logger, 'recv', mbap(0x0003, 2, Buffer.from([0x83, 0x02])));
        assert.ok(messages[0].startsWith('[modbus ERR] FC3 read holding registers EXCEPTION 0x02 (ILLEGAL DATA ADDRESS) (txn 0x0003 unit 2) :: '));
    });

    it('includes the raw hex dump of the whole frame', () => {
        const { logger, messages } = capture();
        logFrame(logger, 'send', mbap(0x0001, 1, Buffer.from([0x03, 0x00, 0x00, 0x00, 0x01])));
        assert.ok(messages[0].endsWith(':: 00 01 00 00 00 06 01 03 00 00 00 01'));
    });

    it('is a no-op when the logger has no silly method', () => {
        assert.doesNotThrow(() => logFrame({}, 'send', Buffer.from([0x01, 0x02])));
    });
});
