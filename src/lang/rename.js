'use strict';

/**
 * Renaming of a declared name within one unit.
 *
 * A rename is admitted only when it changes nothing but the spelling: the renamed text is analysed again, and the symbol must hold the same occurrences as before while the unit reports the same diagnostic codes. A new name that captures a foreign reference, is captured by another declaration, or collides with a declaration therefore refuses instead of producing a unit that means something else.
 *
 * A rename edits the occurrences analysis found. A declaration the parser abandoned holds occurrences analysis does not see, and a field is found only where type checking ran to its end; in both cases the rename refuses instead of leaving occurrences behind.
 *
 * A refusal carries a reason from a closed set: 'no-name' when the position names nothing, 'builtin' for a name of the language, 'external' for a name declared in an imported source, 'incomplete' when faults of the unit can hide occurrences, 'invalid-name' when the new name is not an identifier, and 'conflict' when the rename would change meaning.
 *
 * The module does not depend on the editor API.
 */

const { KEYWORDS } = require('../language');
const { analyze } = require('./analyze');
const { Severity } = require('./diagnostics');
const { symbolAt } = require('./navigate');

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Codes of the phases whose faults remove a declaration from the syntax tree. */
const SYNTAX_CODE = /^[LPA]/;

/**
 * Reports whether a text may serve as a declared name: an identifier that is neither the wildcard nor a keyword.
 *
 * @param {string} name the candidate
 * @returns {boolean} true when the name is admissible
 */
function validName(name) {
    return IDENTIFIER.test(name) && name !== '_' && !KEYWORDS.includes(name);
}

function refuse(reason, name) {
    return { ok: false, reason, name };
}

/** Reports whether faults of the unit can hide occurrences of a symbol from analysis. */
function obscured(analysis, symbol) {
    if (analysis.diagnostics.some((d) => d.severity === Severity.ERROR && SYNTAX_CODE.test(d.code))) {
        return true;
    }
    return symbol.kind === 'field' && !analysis.types.complete;
}

function targetOf(analysis, line, column) {
    const hit = symbolAt(analysis, line, column);
    if (hit === null) {
        return refuse('no-name', '');
    }
    if (hit.symbol.origin) {
        return refuse('external', hit.symbol.name);
    }
    if (hit.symbol.nameAt < 0) {
        return refuse('builtin', hit.symbol.name);
    }
    if (obscured(analysis, hit.symbol)) {
        return refuse('incomplete', hit.symbol.name);
    }
    return { ok: true, index: hit.index, symbol: hit.symbol };
}

/**
 * Decides whether the name at a position can be renamed.
 *
 * @param {object} analysis an analysis result
 * @param {number} line one-based line
 * @param {number} column one-based column
 * @returns {{ok: true, span: object, name: string}|{ok: false, reason: string, name: string}} the span of the occurrence and the current name, or a refusal
 */
function prepare(analysis, line, column) {
    const target = targetOf(analysis, line, column);
    return target.ok ? { ok: true, span: analysis.tokens.span(target.index), name: target.symbol.name } : target;
}

/**
 * Computes the edits that rename the name at a position.
 *
 * @param {object} analysis an analysis result
 * @param {number} line one-based line
 * @param {number} column one-based column
 * @param {string} newName the new name
 * @returns {{ok: true, edits: Array<{span: object, text: string}>}|{ok: false, reason: string, name: string}} one edit per occurrence, or a refusal
 */
function rename(analysis, line, column, newName) {
    const target = targetOf(analysis, line, column);
    if (!target.ok) {
        return target;
    }
    if (!validName(newName)) {
        return refuse('invalid-name', newName);
    }
    const { tokens } = analysis;
    const symbol = target.symbol;
    if (newName === symbol.name) {
        return { ok: true, edits: [] };
    }

    let text = tokens.source;
    for (let i = symbol.refs.length - 1; i >= 0; i--) {
        text = text.slice(0, tokens.start(symbol.refs[i])) + newName + text.slice(tokens.end(symbol.refs[i]));
    }
    const after = analyze(text, analysis.context);
    // An identifier replaces an identifier, so token indices carry over; a changed token count means the new name fused with its surroundings.
    const twin = after.tokens.size === tokens.size ? after.resolution.symbolAt(symbol.nameAt) : null;
    const codes = (result) => result.diagnostics.map((d) => d.code).join(' ');
    const unchanged = twin !== null && twin.nameAt === symbol.nameAt && twin.refs.length === symbol.refs.length
        && twin.refs.every((at, i) => at === symbol.refs[i]) && codes(after) === codes(analysis);
    if (!unchanged) {
        return refuse('conflict', newName);
    }
    return { ok: true, edits: symbol.refs.map((at) => ({ span: tokens.span(at), text: newName })) };
}

module.exports = { prepare, rename, obscured, validName };