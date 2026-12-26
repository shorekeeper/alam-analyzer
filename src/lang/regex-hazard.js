'use strict';

/**
 * Syntactic scanner for pattern shapes whose backtracking cost can grow exponentially with the input, mirrored from the compiler.
 *
 * Two shapes are rejected: a group under an unbounded quantifier whose body itself contains an unbounded quantifier, as in '(x+)+', and a group under an unbounded quantifier with two textually identical alternatives, as in '(x|x)+'. The scan is conservative and does not analyse the automaton. Escapes, quoted spans, and character classes are skipped.
 *
 * The module does not depend on the editor API.
 */

function isDigit(c) {
    return c >= '0' && c <= '9';
}

/** Returns the index past the quantifier starting at an index, a lazy or possessive suffix included, or the index itself when none starts there. */
function quantifierEnd(p, i) {
    const n = p.length;
    if (i >= n) {
        return i;
    }
    const c = p[i];
    let end;
    if (c === '+' || c === '*' || c === '?') {
        end = i + 1;
    } else if (c === '{') {
        let j = i + 1;
        while (j < n && isDigit(p[j])) {
            j++;
        }
        if (j === i + 1) {
            return i;
        }
        if (j < n && p[j] === ',') {
            j++;
            while (j < n && isDigit(p[j])) {
                j++;
            }
        }
        if (j >= n || p[j] !== '}') {
            return i;
        }
        end = j + 1;
    } else {
        return i;
    }
    if (end < n && (p[end] === '?' || p[end] === '+')) {
        end++;
    }
    return end;
}

/** Reports whether the quantifier starting at an index has no upper bound. */
function unbounded(p, i) {
    const c = p[i];
    if (c === '+' || c === '*') {
        return true;
    }
    return c === '{' && p[p.indexOf('}', i) - 1] === ',';
}

/** Returns the index of the bracket closing the character class opened at an index, or the pattern length when unclosed. */
function classEnd(p, i) {
    const n = p.length;
    let j = i + 1;
    if (j < n && p[j] === '^') {
        j++;
    }
    // A closing bracket in first position is a literal member of the class.
    if (j < n && p[j] === ']') {
        j++;
    }
    while (j < n && p[j] !== ']') {
        j += p[j] === '\\' ? 2 : 1;
    }
    return Math.min(j, n);
}

/** Returns the index past the quoted span whose body starts at an index. */
function quoteEnd(p, from) {
    const end = p.indexOf('\\E', from);
    return end < 0 ? p.length : end + 2;
}

function closeAlternative(group, pattern, end) {
    group.alternatives.push(pattern.slice(group.start, end));
    group.start = end + 1;
}

/**
 * Scans a pattern for a hazardous shape.
 *
 * @param {string} pattern the pattern source
 * @returns {string|null} a short description of the first hazard found, or null when none is found
 */
function check(pattern) {
    // The bottom frame stands for the whole pattern; it is never closed, so an unmatched ')' cannot empty the stack.
    const open = [{ alternatives: [], start: 0, unboundedInside: false }];
    const top = () => open[open.length - 1];
    const n = pattern.length;
    let i = 0;
    while (i < n) {
        const c = pattern[i];
        if (c === '\\') {
            i = pattern.startsWith('Q', i + 1) ? quoteEnd(pattern, i + 2) : i + 2;
        } else if (c === '[') {
            i = classEnd(pattern, i) + 1;
        } else if (c === '(') {
            const start = pattern.startsWith('?:', i + 1) ? i + 3 : i + 1;
            open.push({ alternatives: [], start, unboundedInside: false });
            i = start;
        } else if (c === '|') {
            closeAlternative(top(), pattern, i);
            i++;
        } else if (c === ')' && open.length > 1) {
            const closed = open.pop();
            closeAlternative(closed, pattern, i);
            const after = quantifierEnd(pattern, i + 1);
            const repeated = after > i + 1 && unbounded(pattern, i + 1);
            if (repeated && closed.unboundedInside) {
                return 'a nested unbounded quantifier';
            }
            if (repeated && new Set(closed.alternatives).size !== closed.alternatives.length) {
                return 'a repeated group of identical alternatives';
            }
            // An unbounded quantifier anywhere below taints every enclosing group, whichever level it sits on.
            top().unboundedInside ||= repeated || closed.unboundedInside;
            i = after;
        } else {
            const after = quantifierEnd(pattern, i);
            if (after > i) {
                top().unboundedInside ||= unbounded(pattern, i);
                i = after;
            } else {
                i++;
            }
        }
    }
    return null;
}

module.exports = { check };