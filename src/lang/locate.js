'use strict';

/**
 * Position lookup over a token buffer and a syntax tree.
 *
 * Positions are one-based lines and columns in UTF-16 code units, the coordinates of tokens and diagnostics. The functions are pure and allocate only their results.
 *
 * The module does not depend on the editor API.
 */

const { span } = require('./diagnostics');
const { TokenKind: K } = require('./tokens');

function isNode(value) {
    return value !== null && typeof value === 'object' && typeof value.kind === 'string' && typeof value.first === 'number';
}

/**
 * Enumerates the child nodes of a node with the property each is held under, in source order.
 *
 * The enumeration is structural: a property holding a node, or an array holding nodes, contributes them. The parser stores nothing else of that shape, so no table of node kinds is needed.
 *
 * @param {object} node a node built by the parser
 * @returns {Array<{node: object, role: string}>} the children
 */
function children(node) {
    const out = [];
    for (const role of Object.keys(node)) {
        const value = node[role];
        if (isNode(value)) {
            out.push({ node: value, role });
        } else if (Array.isArray(value)) {
            for (const item of value) {
                if (isNode(item)) {
                    out.push({ node: item, role });
                }
            }
        }
    }
    return out.sort((a, b) => a.node.first - b.node.first);
}

/**
 * Finds the token at a position.
 *
 * @param {import('./tokens').TokenBuffer} tokens the token buffer
 * @param {number} line one-based line
 * @param {number} column one-based column
 * @param {boolean} inclusiveEnd whether a position directly behind the last character of a token still belongs to it, as a caret does; a pointer position does not
 * @returns {number} the token index, or -1 when the position lies in trivia or at the end of input
 */
function tokenAt(tokens, line, column, inclusiveEnd) {
    let lo = 0;
    let hi = tokens.size - 1;
    let found = -1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (tokens.line(mid) < line || (tokens.line(mid) === line && tokens.column(mid) <= column)) {
            found = mid;
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }
    // A caret between two adjacent tokens belongs to the one it stands before, which the search has found.
    if (found < 0 || tokens.kind(found) === K.EOF) {
        return found > 0 && inclusiveEnd && endsAt(tokens, found - 1, line, column) ? found - 1 : -1;
    }
    const endLine = tokens.endLine(found);
    const endColumn = tokens.endColumn(found);
    if (line < endLine || (line === endLine && column < endColumn)) {
        return found;
    }
    return inclusiveEnd && endsAt(tokens, found, line, column) ? found : -1;
}

function endsAt(tokens, index, line, column) {
    return tokens.endLine(index) === line && tokens.endColumn(index) === column;
}

/**
 * Returns the chain of nodes that contain a token, outermost first.
 *
 * @param {Array<object>} declarations the declaration nodes of a unit
 * @param {number} index a token index
 * @returns {Array<{node: object, role: string}>} the chain; empty when no declaration holds the token. The role of a declaration is 'decl'.
 */
function pathAt(declarations, index) {
    const path = [];
    let level = declarations.map((node) => ({ node, role: 'decl' }));
    for (;;) {
        const hit = level.find((candidate) => candidate.node.first <= index && index <= candidate.node.last);
        if (hit === undefined) {
            return path;
        }
        path.push(hit);
        level = children(hit.node);
    }
}

/**
 * Returns the span from the first character of one token to the end of another.
 *
 * @param {import('./tokens').TokenBuffer} tokens the token buffer
 * @param {number} first index of the first token
 * @param {number} last index of the last token
 * @returns {{line: number, column: number, endLine: number, endColumn: number}} the span
 */
function spanOf(tokens, first, last) {
    return span(tokens.line(first), tokens.column(first), tokens.endLine(last), tokens.endColumn(last));
}

module.exports = { children, tokenAt, pathAt, spanOf };