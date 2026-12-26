'use strict';

/**
 * Token classes and token storage of the ALAM lexer.
 *
 * The class set is closed and mirrors the compiler: every token carries exactly one class. Keyword classes are derived from the keyword table of the vocabulary, so the two cannot disagree.
 *
 * The module does not depend on the editor API.
 */

const { KEYWORDS } = require('../language');
const { span } = require('./diagnostics');

/** Class names by ordinal. */
const KIND_NAMES = Object.freeze([
    // Names and literals.
    'IDENT', 'WILDCARD', 'INT', 'REAL', 'DURATION', 'TEXT', 'RULE_ID',
    // Keywords, in the order of the vocabulary table.
    ...KEYWORDS.map((word) => 'KW_' + word.toUpperCase()),
    // Punctuation.
    'LBRACE', 'RBRACE', 'LPAREN', 'RPAREN', 'LBRACKET', 'RBRACKET', 'COMMA', 'SEMI',
    // Operators.
    'COLONCOLON', 'COLON', 'ARROW', 'FATARROW', 'ASSIGN', 'EQEQ', 'BANGEQ', 'LT', 'GT', 'LE', 'GE', 'AMPAMP', 'PIPEPIPE', 'BANG',
    'DOTDOT', 'DOT', 'PLUS', 'MINUS', 'STAR', 'SLASH', 'PERCENT', 'TILDE',
    // Control.
    'ERROR', 'EOF',
]);

/** Token classes: a frozen map from class name to ordinal. */
const TokenKind = Object.freeze(Object.fromEntries(KIND_NAMES.map((name, ordinal) => [name, ordinal])));

/** Keywords grouped by length, so recognition compares source characters in place against the few words of one length. */
const KEYWORDS_BY_LENGTH = [];
for (const word of KEYWORDS) {
    (KEYWORDS_BY_LENGTH[word.length] ??= []).push(Object.freeze({ word, kind: TokenKind['KW_' + word.toUpperCase()] }));
}

/**
 * Classifies a word of the source as a keyword.
 *
 * @param {string} source the source text
 * @param {number} start offset of the first character of the word
 * @param {number} length length of the word
 * @returns {number} the keyword class, or -1 when the word is not a keyword
 */
function keywordKind(source, start, length) {
    const candidates = KEYWORDS_BY_LENGTH[length];
    if (candidates === undefined) {
        return -1;
    }
    for (const candidate of candidates) {
        // The candidate has the length of the word, so a prefix match at the word start is an exact match; no substring is materialised.
        if (source.startsWith(candidate.word, start)) {
            return candidate.kind;
        }
    }
    return -1;
}

/**
 * Structure-of-arrays token storage.
 *
 * Each token occupies one slot across parallel typed arrays: class ordinal, start and end offsets, the one-based line and column of its first character and of its exclusive end, and an index into a pool of decoded strings. Only TEXT tokens hold a pool entry; every other surface form is recovered on demand from the retained source.
 *
 * The buffer is written by the lexer through {@link TokenBuffer#add} and is treated as read-only afterwards.
 */
class TokenBuffer {

    #source;
    #kind;
    #start;
    #end;
    #line;
    #column;
    #endLine;
    #endColumn;
    #aux;
    #pool = [];
    #size = 0;

    /**
     * Creates an empty buffer.
     *
     * @param {string} source the source text the tokens address
     * @param {number} capacity initial slot capacity
     */
    constructor(source, capacity) {
        const slots = Math.max(16, capacity);
        this.#source = source;
        this.#kind = new Uint8Array(slots);
        this.#start = new Int32Array(slots);
        this.#end = new Int32Array(slots);
        this.#line = new Int32Array(slots);
        this.#column = new Int32Array(slots);
        this.#endLine = new Int32Array(slots);
        this.#endColumn = new Int32Array(slots);
        this.#aux = new Int32Array(slots);
    }

    /**
     * Appends one token. Reserved for the lexer.
     *
     * @param {number} kind class ordinal
     * @param {number} start offset of the first character
     * @param {number} end exclusive end offset
     * @param {number} line one-based line of the first character
     * @param {number} column one-based column of the first character
     * @param {number} endLine one-based line of the exclusive end
     * @param {number} endColumn one-based column of the exclusive end
     * @param {string} [decoded] escape-decoded body of a TEXT token
     * @returns {void}
     */
    add(kind, start, end, line, column, endLine, endColumn, decoded) {
        if (this.#size === this.#kind.length) {
            this.#grow();
        }
        const i = this.#size++;
        this.#kind[i] = kind;
        this.#start[i] = start;
        this.#end[i] = end;
        this.#line[i] = line;
        this.#column[i] = column;
        this.#endLine[i] = endLine;
        this.#endColumn[i] = endColumn;
        if (decoded === undefined) {
            this.#aux[i] = -1;
        } else {
            this.#pool.push(decoded);
            this.#aux[i] = this.#pool.length - 1;
        }
    }

    #grow() {
        const widen = (old) => {
            const next = new old.constructor(old.length << 1);
            next.set(old);
            return next;
        };
        this.#kind = widen(this.#kind);
        this.#start = widen(this.#start);
        this.#end = widen(this.#end);
        this.#line = widen(this.#line);
        this.#column = widen(this.#column);
        this.#endLine = widen(this.#endLine);
        this.#endColumn = widen(this.#endColumn);
        this.#aux = widen(this.#aux);
    }

    /** Returns the number of tokens, including the terminal EOF token. */
    get size() {
        return this.#size;
    }

    /** Returns the class ordinal of the token at an index. */
    kind(i) {
        return this.#kind[i];
    }

    /** Returns the class name of the token at an index. */
    kindName(i) {
        return KIND_NAMES[this.#kind[i]];
    }

    /** Returns the offset of the first character of the token at an index. */
    start(i) {
        return this.#start[i];
    }

    /** Returns the exclusive end offset of the token at an index. */
    end(i) {
        return this.#end[i];
    }

    /** Returns the one-based line of the token at an index. */
    line(i) {
        return this.#line[i];
    }

    /** Returns the one-based column of the token at an index. */
    column(i) {
        return this.#column[i];
    }

    /** Returns the one-based line of the exclusive end of the token at an index. */
    endLine(i) {
        return this.#endLine[i];
    }

    /** Returns the one-based column of the exclusive end of the token at an index. */
    endColumn(i) {
        return this.#endColumn[i];
    }

    /**
     * Returns the span of the token at an index. The span is allocated per call and is meant for diagnostics, not for scanning.
     *
     * @param {number} i token index
     * @returns {{line: number, column: number, endLine: number, endColumn: number}} the span
     */
    span(i) {
        return span(this.#line[i], this.#column[i], this.#endLine[i], this.#endColumn[i]);
    }

    /** Materialises the verbatim source slice of the token at an index. */
    lexeme(i) {
        return this.#source.slice(this.#start[i], this.#end[i]);
    }

    /** Returns the source text the tokens address. */
    get source() {
        return this.#source;
    }

    /**
     * Materialises the verbatim source slice from the first character of one token to the end of another, trivia between them included.
     *
     * @param {number} first index of the first token
     * @param {number} last index of the last token, not less than the first
     * @returns {string} the slice
     */
    text(first, last) {
        return this.#source.slice(this.#start[first], this.#end[last]);
    }

    /**
     * Returns the value of an INT token. The lexer admits the signed 64-bit range, which exceeds the exact range of a number, so the value is a BigInt decoded on demand.
     *
     * @param {number} i index of an INT token
     * @returns {bigint} the decoded value
     */
    intValue(i) {
        return BigInt(this.lexeme(i));
    }

    /** Returns the decoded value of a REAL token. */
    realValue(i) {
        return Number(this.lexeme(i));
    }

    /** Returns the escape-decoded body of a TEXT token. */
    textValue(i) {
        return this.#pool[this.#aux[i]];
    }
}

module.exports = { TokenKind, KIND_NAMES, TokenBuffer, keywordKind };