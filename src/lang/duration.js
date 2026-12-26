'use strict';

/**
 * Duration literals of the ALAM definition language.
 *
 * A literal is a non-empty sequence of digit runs each followed by a unit letter; the lexer admits no other shape, so decoding has no failure mode. Spans are exact BigInt millisecond counts: a literal beyond the signed 64-bit range keeps its mathematical value here.
 *
 * The module does not depend on the editor API.
 */

/** Milliseconds per unit letter. */
const UNIT_MILLIS = Object.freeze({ s: 1000n, m: 60000n, h: 3600000n, d: 86400000n, w: 604800000n });

/** Unit letters from the largest to the smallest, the order of the canonical form. */
const UNITS_DESCENDING = Object.freeze(['w', 'd', 'h', 'm', 's']);

const SEGMENT = /([0-9]+)([smhdw])/g;

/**
 * Decodes a duration literal.
 *
 * @param {string} lexeme the literal as lexed, such as '1d12h'
 * @returns {bigint} the span in milliseconds
 */
function millis(lexeme) {
    let total = 0n;
    for (const segment of lexeme.matchAll(SEGMENT)) {
        total += BigInt(segment[1]) * UNIT_MILLIS[segment[2]];
    }
    return total;
}

/**
 * Renders a span in the canonical compact form of the compiler: the largest-unit decomposition, such as '1h30m'; zero renders as '0s'.
 *
 * @param {bigint} value a non-negative span in milliseconds
 * @returns {string} the canonical form
 */
function format(value) {
    if (value === 0n) {
        return '0s';
    }
    let rest = value;
    let out = '';
    for (const unit of UNITS_DESCENDING) {
        const quotient = rest / UNIT_MILLIS[unit];
        if (quotient > 0n) {
            out += String(quotient) + unit;
        }
        rest %= UNIT_MILLIS[unit];
    }
    return out;
}

module.exports = { millis, format };