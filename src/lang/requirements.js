'use strict';

/**
 * The permissions the system actor needs for a rule to issue what its verdict can ask for.
 *
 * The permissions are those the resolver demands of the tokens a sanction descriptor materialises to: the measure directive of a sanction without a layout, the count directive of a citation, the as directive of staff attribution, the escalate directive of escalation steps, every annotation of the descriptor, every annotation of the layout it is issued under, and the commutation grant where its measure differs from that of the layout. Only what is statically known is counted, so a field that depends on the event adds nothing. Verification reports a missing permission for most of these and not for the escalate directive of escalation steps; the resolver demands that one all the same.
 *
 * The module does not depend on the editor API.
 */

const { CTOR_NAMES, permission } = require('./annotations');
const { viewOf } = require('./binding');
const { SEVERITY } = require('./measures');
const { sanctionsOf } = require('./outcomes');

const MITIGATE = 'minutiae.commute.mitigate';
const AGGRAVATE = 'minutiae.commute.aggravate';

/**
 * Lists the permissions a rule needs.
 *
 * @param {object} analysis an analysis result
 * @param {object} rule a rule declaration node
 * @returns {{nodes: Array<string>, missing: (Array<string>|null)}|null} the permission nodes in lexical order and those among them the policy of the context does not grant, null in their place when no policy is known; null when the unit was not verified
 */
function requirements(analysis, rule) {
    const { verification, context, stamped } = analysis;
    if (!verification) {
        return null;
    }
    const nodes = new Set();
    const need = (name) => nodes.add(permission(name));
    for (const lit of sanctionsOf(analysis, rule)) {
        const terms = (name) => {
            const init = lit.fields.find((f) => f.name === name);
            const fact = init === undefined ? null : verification.factOf(init);
            return fact === null ? null : fact;
        };
        const layout = terms('layout');
        if (layout === null) {
            // The literal stands where the walk of verification did not enter.
            continue;
        }
        const blank = (term) => term !== null && term.value !== undefined && term.value.tag === 'text' && term.value.value.trim() === '';
        if (!layout.dynamic && layout.terms.every(blank)) {
            need('measure');
        }
        const each = (name, visit) => (terms(name)?.terms ?? []).filter((term) => term !== null).forEach(visit);
        each('cite', (term) => term.items !== undefined && term.items.length > 0 && need('count'));
        each('attribution', (term) => term.ctor === 'Staff' && need('as'));
        each('escalation', (term) => term.ctor === 'Steps' && need('escalate'));
        each('annotations', (term) => {
            for (const item of term.items ?? []) {
                const name = item === null ? undefined : CTOR_NAMES[item.ctor];
                if (name !== undefined) {
                    need(name);
                }
            }
        });
    }
    const view = viewOf(context, { name: context.origin ?? '', ...stamped });
    for (const use of view === null ? [] : verification.uses) {
        if (use.rule !== rule.name) {
            continue;
        }
        for (const key of use.keys) {
            const layout = view.layouts.get(key);
            if (layout === undefined || layout === null) {
                continue;
            }
            layout.annotations.forEach(need);
            for (const measure of use.measures) {
                const order = SEVERITY[measure] - SEVERITY[layout.measure];
                if (order !== 0) {
                    nodes.add(order < 0 ? MITIGATE : AGGRAVATE);
                }
            }
        }
    }
    const all = [...nodes].sort();
    const policy = context.policy ?? null;
    return { nodes: all, missing: policy === null ? null : all.filter((node) => !policy.grants(node)) };
}

module.exports = { requirements };