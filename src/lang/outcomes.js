'use strict';

/**
 * The outcomes of a rule: what each sanction descriptor its verdict can produce asks for.
 *
 * The descriptors are the sanction literals found in the verdict of the rule and in the bodies of the templates instantiated from it, directly or through other templates. For each, the statically known alternatives of its layout, measure, duration, and annotations are reported as verification established them. A literal inside a template holds the alternatives of every instantiation of the unit that reaches it, not only of those the rule makes. Verification runs only over a unit without errors, so only there outcomes exist.
 *
 * The module does not depend on the editor API.
 */

const { children } = require('./locate');
const { symbolAt } = require('./navigate');

/** The fields of a descriptor an outcome reports, in report order. */
const FIELDS = Object.freeze(['layout', 'measure', 'duration', 'annotations']);

/**
 * Lists the sanction literals reachable from the verdict of a rule.
 *
 * @param {object} analysis an analysis result
 * @param {object} rule a rule declaration node
 * @returns {Array<object>} the record-literal nodes typed as sanctions, in source order
 */
function sanctionsOf(analysis, rule) {
    const { resolution, types } = analysis;
    const literals = [];
    const walked = new Set();
    const work = [rule.verdict];
    while (work.length > 0) {
        const node = work.pop();
        if (node.kind === 'RecordLit') {
            const type = types.typeOf(node);
            if (type !== null && type.tag === 'rec' && type.name === 'Sanction') {
                literals.push(node);
            }
        } else if (node.kind === 'Instantiate' && node.target.kind === 'NameRef') {
            // Which body an instantiation selects depends on argument values, so every body is searched, once per template.
            const template = resolution.symbolAt(node.target.at);
            if (template !== null && template.kind === 'template' && template.node !== null && !walked.has(template)) {
                walked.add(template);
                work.push(template.node.body, ...template.specs.map((spec) => spec.body));
            }
        }
        for (const child of children(node)) {
            work.push(child.node);
        }
    }
    return literals.sort((a, b) => a.at - b.at);
}

/**
 * Lists the outcomes of the rule a position names.
 *
 * @param {object} analysis an analysis result
 * @param {number} line one-based line
 * @param {number} column one-based column
 * @returns {Array<{span: object, layout: object, measure: object, duration: object, annotations: object}>|null} one outcome per sanction literal, in source order, each with the span of the brace of the literal and, per field, the alternatives as text and whether an alternative depends on the event; null when the position names no rule declared in the unit or the unit was not verified
 */
function outcomes(analysis, line, column) {
    const { tokens, verification } = analysis;
    const hit = symbolAt(analysis, line, column);
    if (hit === null || hit.symbol.kind !== 'rule' || hit.symbol.node === null || !verification) {
        return null;
    }
    const out = [];
    for (const lit of sanctionsOf(analysis, hit.symbol.node)) {
        const row = { span: tokens.span(lit.at) };
        let reached = true;
        for (const name of FIELDS) {
            const init = lit.fields.find((f) => f.name === name);
            const fact = init === undefined ? null : verification.factOf(init);
            if (fact === null) {
                // The literal stands in a branch of syntax the walk of verification did not enter.
                reached = false;
                break;
            }
            row[name] = fact;
        }
        if (reached) {
            out.push(row);
        }
    }
    return out;
}

module.exports = { FIELDS, outcomes, sanctionsOf };