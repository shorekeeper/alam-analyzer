'use strict';

/**
 * Text patterns of the match operator, as far as they can be judged without the pattern dialect of the server.
 *
 * The server compiles a pattern with its platform library, whose dialect is not the one available here. Two things are decided regardless. A pattern has a fault every dialect rejects when a group or a character class is left open, a group is closed that was never opened, or a repetition sign stands where nothing precedes it. A pattern is portable when it is written only in constructs both dialects read alike: literal characters, '.', '^', groups, alternation, the repetition signs '*', '+', '?' with an optional lazy mark, character classes of plain characters and ranges, the classes '\d' and '\w', and escaped punctuation.
 *
 * Both judgements are conservative: a pattern without a reported fault may still be rejected by the server, and a pattern that is not portable may still match alike.
 *
 * The module does not depend on the editor API.
 */

/** Characters that may follow a backslash outside a character class in a portable pattern, beside 'd' and 'w'. */
const SYNTAX = '^$\\.*+?()[]{}|/';

/** Characters that may follow a backslash inside a character class in a portable pattern. */
const CLASS_ESCAPES = '\\]^-[';

/** An inline flag group that switches comment mode on; under it brackets may stand in comments, so nothing is judged. */
const COMMENT_MODE = /\(\?[A-Za-z-]*x/;

/** Returns the index past the escape that starts at a backslash: a quoted span runs to its end mark, a control escape takes the character it names. */
function escapeEnd(p, i) {
    const next = p[i + 1];
    if (next === 'Q') {
        const end = p.indexOf('\\E', i + 2);
        return end < 0 ? p.length : end + 2;
    }
    return next === 'c' ? i + 3 : i + 2;
}

/** Returns the index past the character class opened at an index, nested classes included, or -1 when it is left open. */
function classEnd(p, i) {
    let depth = 0;
    let j = i;
    while (j < p.length) {
        const c = p[j];
        if (c === '\\') {
            j = escapeEnd(p, j);
        } else if (c === '[') {
            depth++;
            j++;
            if (p[j] === '^') {
                j++;
            }
            // A closing bracket in first position is a literal member of the class.
            if (p[j] === ']') {
                j++;
            }
        } else if (c === ']') {
            depth--;
            j++;
            if (depth === 0) {
                return j;
            }
        } else {
            j++;
        }
    }
    return -1;
}

/**
 * Finds a fault of a pattern that every pattern dialect rejects.
 *
 * @param {string} pattern the pattern source
 * @returns {string|null} a description of the first such fault, or null when none is found
 */
function fault(pattern) {
    if (COMMENT_MODE.test(pattern)) {
        return null;
    }
    let depth = 0;
    // Whether nothing stands yet in the alternative the scan is in; a repetition sign there repeats nothing.
    let fresh = true;
    let i = 0;
    while (i < pattern.length) {
        const c = pattern[i];
        if (c === '\\') {
            i = escapeEnd(pattern, i);
            fresh = false;
        } else if (c === '[') {
            i = classEnd(pattern, i);
            if (i < 0) {
                return 'Unclosed character class';
            }
            fresh = false;
        } else if (c === '(') {
            depth++;
            i++;
            // What follows '(?' is a group prefix whose reading belongs to the dialect; the signs in it are not repetition signs.
            fresh = pattern[i] !== '?';
        } else if (c === ')') {
            if (depth === 0) {
                return "Unmatched closing ')'";
            }
            depth--;
            i++;
            fresh = false;
        } else if (c === '|') {
            fresh = true;
            i++;
        } else {
            if (fresh && (c === '*' || c === '+' || c === '?')) {
                return "Dangling meta character '" + c + "'";
            }
            fresh = false;
            i++;
        }
    }
    return depth > 0 ? 'Unclosed group' : null;
}

/** Returns the index past one member of a plain character class, or -1 when the member is not portable. */
function atomEnd(p, j) {
    const c = p[j];
    if (c === undefined || c === '[' || c === ']' || (c === '&' && p[j + 1] === '&')) {
        return -1;
    }
    if (c === '\\') {
        return CLASS_ESCAPES.includes(p[j + 1] ?? ' ') ? j + 2 : -1;
    }
    return j + (p.codePointAt(j) > 0xFFFF ? 2 : 1);
}

/** Returns the index past a character class of plain characters and ranges, or -1 when the class holds anything else. */
function plainClassEnd(p, i) {
    let j = i + 1;
    if (p[j] === '^') {
        j++;
    }
    if (p[j] === ']') {
        return -1;
    }
    let first = true;
    while (j < p.length && p[j] !== ']') {
        // A dash is a plain member only at either end of the class; elsewhere its reading depends on what surrounds it.
        const dash = p[j] === '-';
        if (dash && !first) {
            return -1;
        }
        j = atomEnd(p, j);
        if (j < 0) {
            return -1;
        }
        first = false;
        if (p[j] === '-') {
            if (p[j + 1] === ']') {
                j++;
            } else if (dash || p[j + 1] === '-') {
                return -1;
            } else {
                j = atomEnd(p, j + 1);
                if (j < 0) {
                    return -1;
                }
            }
        }
    }
    return j < p.length ? j + 1 : -1;
}

/**
 * Compiles a pattern when it is written only in constructs both pattern dialects read alike.
 *
 * @param {string} pattern the pattern source
 * @returns {{regex: RegExp, dotted: boolean}|null} the compiled pattern, to be tested for a match anywhere in a text, and whether it uses '.', which the two dialects read differently over a text that holds U+0085; null when the pattern is not portable
 */
function portable(pattern) {
    let dotted = false;
    let i = 0;
    while (i < pattern.length) {
        const c = pattern[i];
        if (c === '\\') {
            const escaped = pattern[i + 1] ?? ' ';
            if (escaped !== 'd' && escaped !== 'w' && !SYNTAX.includes(escaped)) {
                return null;
            }
            i += 2;
        } else if (c === '[') {
            i = plainClassEnd(pattern, i);
            if (i < 0) {
                return null;
            }
        } else if (c === '(') {
            if (pattern[i + 1] !== '?') {
                i++;
            } else if (pattern[i + 2] === ':') {
                i += 3;
            } else {
                return null;
            }
        } else if (c === '*' || c === '+' || c === '?') {
            i++;
            if (pattern[i] === '?') {
                i++;
            }
            // A further sign makes the repetition possessive in one dialect and is a fault in the other.
            if ('*+?'.includes(pattern[i] ?? ' ')) {
                return null;
            }
        } else if (c === '$' || c === '{' || c === '}' || c === ']') {
            return null;
        } else {
            dotted ||= c === '.';
            i++;
        }
    }
    try {
        return { regex: new RegExp(pattern, 'u'), dotted };
    } catch {
        return null;
    }
}

module.exports = { fault, portable };