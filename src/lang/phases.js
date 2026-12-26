'use strict';

/**
 * The phase in which the parts of a unit are evaluated.
 *
 * Three phases are told apart where they meet, inside rules and templates: 'load' for the trigger of a rule, which is reduced to data when the unit is loaded; 'query' for a guard, which runs at dispatch and may read the enforcement environment; 'pure' for a verdict, which runs at dispatch and may not. The guards of the steps of a sequence stand inside the trigger and run at dispatch like any guard; they are not marked apart.
 *
 * The module does not depend on the editor API.
 */

/**
 * Lists the phase of each rule part and template body.
 *
 * @param {object} analysis an analysis result
 * @returns {Array<{startLine: number, endLine: number, phase: string}>} one-based inclusive line ranges in source order; 'phase' is 'load', 'query', or 'pure'
 */
function phases(analysis) {
    const { tokens, declarations } = analysis;
    const out = [];
    const add = (node, phase) => out.push({ startLine: tokens.line(node.first), endLine: tokens.endLine(node.last), phase });
    for (const d of declarations) {
        if (d.kind === 'Rule') {
            add(d.trigger, 'load');
            add(d.guard, 'query');
            add(d.verdict, 'pure');
        } else if (d.kind === 'Template' || d.kind === 'TemplateSpec') {
            add(d.body, d.templateKind === 'GUARD' ? 'query' : 'pure');
        }
    }
    return out;
}

module.exports = { phases };