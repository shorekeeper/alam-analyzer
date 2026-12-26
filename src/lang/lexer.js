'use strict';

/**
 * Single-pass lexer of the ALAM definition language.
 *
 * The scan proceeds left to right with at most two characters of lookahead and no backtracking. Whitespace and comments are discarded between tokens. Classification follows maximal munch with three refinements: a word of exactly one underscore is the wildcard; the letter P followed at once by a dot and a digit begins a rule identifier, consumed greedily; a digit run followed at once by a unit letter begins a duration literal, whose strict alternation of digit runs and unit letters is enforced here.
 *
 * Lexical violations do not abort the scan: the offending span is reported, an ERROR token is emitted so later positions stay addressable, and scanning resumes at the next character. The token stream always ends with EOF.
 *
 * Codes: L001 unexpected character; L002 unterminated text literal; L003 invalid escape; L004 malformed duration literal; L005 integer literal overflow; L006 unterminated block comment; L007 stray '&'; L008 stray '|'.
 *
 * The module does not depend on the editor API.
 */

const { span } = require('./diagnostics');
const { TokenKind: K, TokenBuffer, keywordKind } = require('./tokens');

/** Character codes the scan dispatches on. */
const CH = Object.freeze({
    TAB: 9, LF: 10, CR: 13, SPACE: 32, BANG: 33, QUOTE: 34, PERCENT: 37, AMP: 38, LPAREN: 40, RPAREN: 41, STAR: 42, PLUS: 43,
    COMMA: 44, MINUS: 45, DOT: 46, SLASH: 47, ZERO: 48, NINE: 57, COLON: 58, SEMI: 59, LT: 60, EQ: 61, GT: 62, UPPER_A: 65,
    UPPER_P: 80, UPPER_Z: 90, LBRACKET: 91, BACKSLASH: 92, RBRACKET: 93, UNDERSCORE: 95, LOWER_A: 97, LOWER_Z: 122, LBRACE: 123,
    PIPE: 124, RBRACE: 125, TILDE: 126,
});

/** Decimal digits of the largest signed 64-bit integer. */
const INT64_MAX = '9223372036854775807';

const LETTER = /^\p{L}$/u;
const LETTER_OR_DIGIT = /^[\p{L}\p{Nd}]$/u;

function isDigit(c) {
    return c >= CH.ZERO && c <= CH.NINE;
}

function isAsciiLetter(c) {
    return (c >= CH.LOWER_A && c <= CH.LOWER_Z) || (c >= CH.UPPER_A && c <= CH.UPPER_Z);
}

function isIdentStart(c) {
    return isAsciiLetter(c) || c === CH.UNDERSCORE;
}

function isIdentPart(c) {
    return isIdentStart(c) || isDigit(c);
}

function isUnit(c) {
    return c === 115 || c === 109 || c === 104 || c === 100 || c === 119; // s m h d w
}

/** Reports whether a code unit is a letter of any script. The ASCII range is decided without a string; only other units reach the pattern. */
function isLetter(c) {
    return c < 128 ? isAsciiLetter(c) : LETTER.test(String.fromCharCode(c));
}

function isLetterOrDigit(c) {
    return c < 128 ? isAsciiLetter(c) || isDigit(c) : LETTER_OR_DIGIT.test(String.fromCharCode(c));
}

/** Reports whether the digit run in [start, end) exceeds the signed 64-bit range, comparing digits in place. */
function exceedsInt64(source, start, end) {
    let first = start;
    while (first < end - 1 && source.charCodeAt(first) === CH.ZERO) {
        first++;
    }
    const digits = end - first;
    if (digits !== INT64_MAX.length) {
        return digits > INT64_MAX.length;
    }
    for (let i = 0; i < digits; i++) {
        const d = source.charCodeAt(first + i) - INT64_MAX.charCodeAt(i);
        if (d !== 0) {
            return d > 0;
        }
    }
    return false;
}

/** Mutable cursor over one source. Single-use. */
class Lexer {

    #src;
    #len;
    #out;
    #diags;
    #pos = 0;
    #line = 1;
    #col = 1;

    constructor(source, diagnostics) {
        this.#src = source;
        this.#len = source.length;
        this.#out = new TokenBuffer(source, Math.max(64, Math.floor(source.length / 6)));
        this.#diags = diagnostics;
    }

    run() {
        for (;;) {
            this.#skipTrivia();
            if (this.#pos >= this.#len) {
                this.#emit(K.EOF, this.#pos, this.#line, this.#col);
                return this.#out;
            }
            this.#scanToken();
        }
    }

    // ------------------------------------------------------------------
    // Token producers
    // ------------------------------------------------------------------

    #scanToken() {
        const startPos = this.#pos;
        const startLine = this.#line;
        const startCol = this.#col;
        const c = this.#src.charCodeAt(startPos);
        if (isIdentStart(c)) {
            this.#word(startPos, startLine, startCol);
        } else if (isDigit(c)) {
            this.#number(startPos, startLine, startCol);
        } else if (c === CH.QUOTE) {
            this.#text(startPos, startLine, startCol);
        } else {
            this.#operator(startPos, startLine, startCol);
        }
    }

    #word(startPos, startLine, startCol) {
        this.#advance();
        while (this.#pos < this.#len && isIdentPart(this.#src.charCodeAt(this.#pos))) {
            this.#advance();
        }
        const length = this.#pos - startPos;
        const first = this.#src.charCodeAt(startPos);
        if (length === 1 && first === CH.UNDERSCORE) {
            this.#emit(K.WILDCARD, startPos, startLine, startCol);
            return;
        }
        // Rule identifier: exactly "P" immediately followed by ".digit". The dot is otherwise never part of a word.
        if (length === 1 && first === CH.UPPER_P && this.#dotDigitAhead()) {
            while (this.#dotDigitAhead()) {
                this.#advance();
                this.#digits();
            }
            this.#emit(K.RULE_ID, startPos, startLine, startCol);
            return;
        }
        const keyword = keywordKind(this.#src, startPos, length);
        this.#emit(keyword >= 0 ? keyword : K.IDENT, startPos, startLine, startCol);
    }

    #number(startPos, startLine, startCol) {
        this.#digits();
        // Real literal: '.' immediately followed by a digit. A '.' followed by anything else, a second '.' included, is left to the operator scan.
        if (this.#dotDigitAhead()) {
            this.#advance();
            this.#digits();
            this.#emit(K.REAL, startPos, startLine, startCol);
            return;
        }
        // Duration literal: strict alternation (digits unit)+.
        if (this.#pos < this.#len && isUnit(this.#src.charCodeAt(this.#pos))) {
            let malformed = false;
            for (;;) {
                if (this.#pos >= this.#len || !isUnit(this.#src.charCodeAt(this.#pos))) {
                    malformed = true;
                    break;
                }
                this.#advance();
                if (this.#pos >= this.#len || !isDigit(this.#src.charCodeAt(this.#pos))) {
                    break;
                }
                this.#digits();
            }
            // A letter run after a complete literal, as in "3hx", is malformed and is consumed with it.
            if (!malformed && this.#pos < this.#len && isLetter(this.#src.charCodeAt(this.#pos))) {
                malformed = true;
                while (this.#pos < this.#len && isLetterOrDigit(this.#src.charCodeAt(this.#pos))) {
                    this.#advance();
                }
            }
            if (malformed) {
                this.#fail('L004', startPos, startLine, startCol,
                    "malformed duration literal '" + this.#src.slice(startPos, this.#pos) + "'");
                return;
            }
            this.#emit(K.DURATION, startPos, startLine, startCol);
            return;
        }
        if (exceedsInt64(this.#src, startPos, this.#pos)) {
            this.#fail('L005', startPos, startLine, startCol, 'integer literal exceeds the signed 64-bit range');
            return;
        }
        this.#emit(K.INT, startPos, startLine, startCol);
    }

    #text(startPos, startLine, startCol) {
        this.#advance();
        let decoded = '';
        // Start of the pending run of literal characters; runs are copied whole, so a literal without escapes costs one slice.
        let run = this.#pos;
        while (this.#pos < this.#len && this.#src.charCodeAt(this.#pos) !== CH.QUOTE) {
            if (this.#src.charCodeAt(this.#pos) !== CH.BACKSLASH) {
                this.#advance();
                continue;
            }
            decoded += this.#src.slice(run, this.#pos);
            // The position is taken before the escape is consumed: the escaped character may be a line break, after which the column no longer leads back to the backslash.
            const escapeLine = this.#line;
            const escapeCol = this.#col;
            this.#advance();
            if (this.#pos >= this.#len) {
                run = this.#pos;
                break;
            }
            const escaped = this.#src.charCodeAt(this.#pos);
            this.#advance();
            switch (escaped) {
                case CH.QUOTE: decoded += '"'; break;
                case CH.BACKSLASH: decoded += '\\'; break;
                case 110: decoded += '\n'; break;
                case 116: decoded += '\t'; break;
                case 114: decoded += '\r'; break;
                default:
                    this.#diags.error('L003', span(escapeLine, escapeCol, this.#line, this.#col),
                        "invalid escape '\\" + String.fromCharCode(escaped) + "'");
            }
            run = this.#pos;
        }
        if (this.#pos >= this.#len) {
            // The literal runs to the end of the source. The reported span stops at the end of its first line, so the editor marks the opening quote and not the rest of the file.
            const lineBreak = this.#src.indexOf('\n', startPos);
            let endLine = this.#line;
            let endCol = this.#col;
            if (lineBreak >= 0) {
                const carriage = lineBreak > startPos && this.#src.charCodeAt(lineBreak - 1) === CH.CR ? 1 : 0;
                endLine = startLine;
                endCol = startCol + (lineBreak - startPos) - carriage;
            }
            this.#diags.error('L002', span(startLine, startCol, endLine, endCol), 'unterminated text literal');
            this.#emit(K.ERROR, startPos, startLine, startCol);
            return;
        }
        decoded += this.#src.slice(run, this.#pos);
        this.#advance();
        this.#emit(K.TEXT, startPos, startLine, startCol, decoded);
    }

    #operator(startPos, startLine, startCol) {
        const c = this.#src.charCodeAt(this.#pos);
        this.#advance();
        let kind = -1;
        switch (c) {
            case CH.LBRACE: kind = K.LBRACE; break;
            case CH.RBRACE: kind = K.RBRACE; break;
            case CH.LPAREN: kind = K.LPAREN; break;
            case CH.RPAREN: kind = K.RPAREN; break;
            case CH.LBRACKET: kind = K.LBRACKET; break;
            case CH.RBRACKET: kind = K.RBRACKET; break;
            case CH.COMMA: kind = K.COMMA; break;
            case CH.SEMI: kind = K.SEMI; break;
            case CH.TILDE: kind = K.TILDE; break;
            case CH.PLUS: kind = K.PLUS; break;
            case CH.STAR: kind = K.STAR; break;
            case CH.SLASH: kind = K.SLASH; break;
            case CH.PERCENT: kind = K.PERCENT; break;
            case CH.MINUS: kind = this.#match(CH.GT) ? K.ARROW : K.MINUS; break;
            case CH.EQ: kind = this.#match(CH.GT) ? K.FATARROW : this.#match(CH.EQ) ? K.EQEQ : K.ASSIGN; break;
            case CH.COLON: kind = this.#match(CH.COLON) ? K.COLONCOLON : K.COLON; break;
            case CH.DOT: kind = this.#match(CH.DOT) ? K.DOTDOT : K.DOT; break;
            case CH.BANG: kind = this.#match(CH.EQ) ? K.BANGEQ : K.BANG; break;
            case CH.LT: kind = this.#match(CH.EQ) ? K.LE : K.LT; break;
            case CH.GT: kind = this.#match(CH.EQ) ? K.GE : K.GT; break;
            case CH.AMP: kind = this.#match(CH.AMP) ? K.AMPAMP : -1; break;
            case CH.PIPE: kind = this.#match(CH.PIPE) ? K.PIPEPIPE : -1; break;
            default: break;
        }
        if (kind >= 0) {
            this.#emit(kind, startPos, startLine, startCol);
            return;
        }
        if (c === CH.AMP) {
            this.#fail('L007', startPos, startLine, startCol, "stray '&'; the conjunction operator is '&&'");
            return;
        }
        if (c === CH.PIPE) {
            this.#fail('L008', startPos, startLine, startCol, "stray '|'; the disjunction operator is '||'");
            return;
        }
        // A character outside the basic plane occupies two code units; both are consumed, so it yields one diagnostic naming the whole character and not one per half.
        if (c >= 0xD800 && c <= 0xDBFF && this.#pos < this.#len) {
            const low = this.#src.charCodeAt(this.#pos);
            if (low >= 0xDC00 && low <= 0xDFFF) {
                this.#advance();
            }
        }
        this.#fail('L001', startPos, startLine, startCol, "unexpected character '" + this.#src.slice(startPos, this.#pos) + "'");
    }

    // ------------------------------------------------------------------
    // Trivia and character machinery
    // ------------------------------------------------------------------

    #skipTrivia() {
        while (this.#pos < this.#len) {
            const c = this.#src.charCodeAt(this.#pos);
            const next = this.#pos + 1 < this.#len ? this.#src.charCodeAt(this.#pos + 1) : -1;
            if (c === CH.SPACE || c === CH.TAB || c === CH.CR || c === CH.LF) {
                this.#advance();
            } else if (c === CH.SLASH && next === CH.SLASH) {
                while (this.#pos < this.#len && this.#src.charCodeAt(this.#pos) !== CH.LF) {
                    this.#advance();
                }
            } else if (c === CH.SLASH && next === CH.STAR) {
                const openLine = this.#line;
                const openCol = this.#col;
                this.#advance();
                this.#advance();
                let closed = false;
                while (this.#pos < this.#len) {
                    if (this.#src.charCodeAt(this.#pos) === CH.STAR && this.#pos + 1 < this.#len
                        && this.#src.charCodeAt(this.#pos + 1) === CH.SLASH) {
                        this.#advance();
                        this.#advance();
                        closed = true;
                        break;
                    }
                    this.#advance();
                }
                if (!closed) {
                    // The span covers the opening delimiter only; the comment itself runs to the end of the source.
                    this.#diags.error('L006', span(openLine, openCol, openLine, openCol + 2), 'unterminated block comment');
                }
            } else {
                return;
            }
        }
    }

    #digits() {
        while (this.#pos < this.#len && isDigit(this.#src.charCodeAt(this.#pos))) {
            this.#advance();
        }
    }

    #dotDigitAhead() {
        return this.#pos + 1 < this.#len && this.#src.charCodeAt(this.#pos) === CH.DOT && isDigit(this.#src.charCodeAt(this.#pos + 1));
    }

    #match(expected) {
        if (this.#pos < this.#len && this.#src.charCodeAt(this.#pos) === expected) {
            this.#advance();
            return true;
        }
        return false;
    }

    #advance() {
        if (this.#src.charCodeAt(this.#pos) === CH.LF) {
            this.#line++;
            this.#col = 1;
        } else {
            this.#col++;
        }
        this.#pos++;
    }

    /** Emits a token that ends at the cursor. */
    #emit(kind, startPos, startLine, startCol, decoded) {
        this.#out.add(kind, startPos, this.#pos, startLine, startCol, this.#line, this.#col, decoded);
    }

    /** Reports an error over the span that ends at the cursor and emits the ERROR token standing for it. */
    #fail(code, startPos, startLine, startCol, message) {
        this.#diags.error(code, span(startLine, startCol, this.#line, this.#col), message);
        this.#emit(K.ERROR, startPos, startLine, startCol);
    }
}

/**
 * Tokenises an entire source.
 *
 * @param {string} source the source text
 * @param {import('./diagnostics').Diagnostics} diagnostics the sink receiving lexical diagnostics
 * @returns {TokenBuffer} the terminated token buffer
 */
function lex(source, diagnostics) {
    return new Lexer(source, diagnostics).run();
}

module.exports = { lex };