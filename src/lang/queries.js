'use strict';

/**
 * Queries written into a unit as comments: a line holding nothing but a line comment with a caret and a question mark asks what stands above the caret.
 *
 * The caret points at a column of the nearest line above that is no query itself, so several queries may follow one line of code. The answer names the type of the innermost expression at that position, the value of a constant, and, for the name of a field of a sanction literal, the alternatives verification established. A caret under nothing that can be answered yields no answer.
 *
 * The module does not depend on the editor API.
 */

const { scalarText } = require('./hints');
const { inspect } = require('./inspect');
const { tokenAt } = require('./locate');

const QUERY = /^\s*\/\/\s*\^\?\s*$/;

/**
 * Answers the queries of a unit.
 *
 * @param {object} analysis an analysis result
 * @returns {Array<{line: number, column: number, label: string, kind: string}>} one answer per answered query, in source order, positioned behind the comment that asks; 'kind' is 'value'
 */
function queries(analysis) {
    const { tokens, evaluation } = analysis;
    const lines = tokens.source.split('\n');
    const out = [];
    // The nearest line above that is no query; zero while there is none.
    let target = 0;
    for (let n = 1; n <= lines.length; n++) {
        const text = lines[n - 1].replace(/\r$/, '');
        if (!QUERY.test(text)) {
            target = n;
            continue;
        }
        const column = text.indexOf('^') + 1;
        // A comment is trivia; a token at the caret means the line lies inside a text literal and asks nothing.
        if (target === 0 || tokenAt(tokens, n, column, false) >= 0) {
            continue;
        }
        const info = inspect(analysis, target, column);
        if (info === null) {
            continue;
        }
        const parts = [];
        if (info.type !== null) {
            parts.push(info.type);
        }
        if (info.symbol !== null && info.symbol.kind === 'constant' && evaluation !== null) {
            const value = evaluation.constants.get(info.symbol.name);
            const shown = value === undefined ? null : scalarText(value);
            if (shown !== null) {
                parts.push('= ' + shown);
            }
        }
        if (info.verified !== null) {
            parts.push('= ' + [...info.verified.alternatives, ...(info.verified.dynamic ? ['?'] : [])].join(' / '));
        }
        if (parts.length === 0 && info.symbol !== null) {
            parts.push(info.symbol.signature.split('\n')[0]);
        }
        if (parts.length > 0) {
            out.push({ line: n, column: text.length + 1, label: parts.join(' '), kind: 'value' });
        }
    }
    return out;
}

module.exports = { queries };