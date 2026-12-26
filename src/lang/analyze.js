'use strict';

/**
 * Entry point of source analysis: runs the compilation phases the analyzer implements over one source text and returns their products.
 *
 * The phases share one diagnostic collection, as they do in the compiler, and are gated as the compiler gates them: evaluation runs only over a unit that parsed, resolved, and type-checked to its end without an error, verification only when evaluation added none, and the checks against layouts only over a unit without an error. Analysis is a pure function of the text and of its context.
 *
 * The context names what lies outside the text; every member is optional.
 * - 'origin' is the path of the unit relative to the definitions directory.
 * - 'load' reads an imported source by path, as {@link module:lang/imports} describes; without it imports stay unlinked and the names they may supply are withheld from diagnostics.
 * - 'rules' is the rule registry as {@link module:lang/rulebook} reads it; without it rule citations are not checked.
 * - 'policy' is the enforcement policy as {@link module:lang/policy} reads it; without it grants and annotation relations are not checked.
 * - 'layouts' holds the definitions of the layout file as {@link module:lang/layouts} reads them, and 'siblings' the layout contributions of the other units of the definitions directory, or null while they are not known; without 'layouts' sanctions are not checked against layouts.
 * - 'files' names where the registries are written: 'rules' and 'layouts' are the files, and 'layoutLines' maps each layout key of the layout file to its line; without it diagnostics and navigation do not point into those files.
 *
 * The module does not depend on the editor API.
 */

const { contribution, viewOf, bind } = require('./binding');
const { check } = require('./check');
const { Diagnostics } = require('./diagnostics');
const { evaluate } = require('./evaluate');
const { link } = require('./imports');
const { lex } = require('./lexer');
const { parse } = require('./parser');
const { resolve } = require('./resolve');
const { cite } = require('./rulebook');
const { verify } = require('./verify');

/**
 * Analyses one source text.
 *
 * @param {string} text the source text
 * @param {object} [context] what lies outside the text
 * @param {object} [state] linking state of the analysis this one is part of; reserved for the analysis of imported sources
 * @returns {{tokens: import('./tokens').TokenBuffer, declarations: Array<object>, imports: Array<object>, resolution: object, types: object, evaluation: (object|null), verification: (object|null), stamped: {layouts: Array<object>, certain: boolean}, context: object, diagnostics: ReadonlyArray<object>}} the token buffer, the declaration nodes that parsed, the link record of every import, the name resolution, the product of type checking, the products of evaluation and of verification or null where the phase did not run, the layout definitions the unit contributes, the context, and the diagnostics of every phase, in report order
 */
function analyze(text, context = {}, state = undefined) {
    const linking = state ?? { active: [context.origin ?? null], loaded: new Map() };
    const diagnostics = new Diagnostics();
    const tokens = lex(text, diagnostics);
    const declarations = parse(tokens, diagnostics);
    const imports = link(declarations, context, linking, analyze);
    const resolution = resolve(tokens, declarations, diagnostics, new Map(imports.map((record) => [record.node, record])));
    const types = check(tokens, declarations, resolution, diagnostics);
    let evaluation = null;
    let verification = null;
    if (!diagnostics.hasErrors && types.complete) {
        evaluation = evaluate(tokens, declarations, resolution, types, diagnostics);
        if (!diagnostics.hasErrors) {
            verification = verify(tokens, resolution, types, evaluation, context, diagnostics);
        }
    }
    cite(tokens, declarations, context.rules ?? null, verification === null ? null : verification.cited, diagnostics);
    const stamped = contribution(evaluation, imports, diagnostics.hasErrors);
    if (verification !== null && !diagnostics.hasErrors) {
        const view = viewOf(context, { name: context.origin ?? '', ...stamped });
        if (view !== null) {
            bind(tokens, verification.uses, view, context, diagnostics);
        }
    }
    return { tokens, declarations, imports, resolution, types, evaluation, verification, stamped, context, diagnostics: diagnostics.all() };
}

module.exports = { analyze };