'use strict';

/**
 * The declarations of a source as a symbol search lists them.
 *
 * Only the syntax of the source is read, so a unit with faults still lists the declarations that parsed, and listing many units stays cheap.
 *
 * The module does not depend on the editor API.
 */

const { Diagnostics } = require('./diagnostics');
const { lex } = require('./lexer');
const { outline } = require('./outline');
const { parse } = require('./parser');

/** Outline kinds of the declarations that carry a name of their own. */
const LISTED = new Set(['constant', 'schema', 'matrix', 'function', 'template', 'rule', 'automaton']);

/**
 * Lists the named top-level declarations of a source.
 *
 * @param {string} text the source text
 * @returns {Array<{name: string, kind: string, detail: string, span: object}>} the name, the outline kind, the outline detail, and the span of the name of each declaration, in source order
 */
function declared(text) {
    const diagnostics = new Diagnostics();
    const tokens = lex(text, diagnostics);
    return outline(tokens, parse(tokens, diagnostics)).filter((entry) => LISTED.has(entry.kind))
        .map((entry) => ({ name: entry.name, kind: entry.kind, detail: entry.detail, span: tokens.span(entry.nameAt) }));
}

module.exports = { declared };