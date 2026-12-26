'use strict';

/**
 * Code lenses of a unit: for every declaration the number of its uses, and for every automaton the rules it resolves to and, in a unit that is planned, a lens for its standing in the dispatch order.
 *
 * The membership of an automaton is read from the syntax tree and the name resolution, the way evaluation assembles it: the members of the parent, then each item in order, a 'use' appending its rule and an 'override' removing the members bound to its event before appending its own. Reading the tree keeps the lens available in a unit with faults and for rules an imported source declares, where evaluation resolves no automaton. An item whose rule does not resolve is passed over.
 *
 * A rule carries two lenses more: of kind 'permissions', in a verified unit, with 'nodes' and 'missing' as {@link module:lang/requirements} lists them; and of kind 'simulate', with 'command' and 'derived' as {@link module:lang/simulate} builds them. The members lens of an automaton carries 'armed': whether the configuration arms the automaton, or null when no policy is known or the unit is never planned.
 *
 * The module does not depend on the editor API.
 */

const { requirements } = require('./requirements');
const { simulation } = require('./simulate');

/** Resolves the members of every automaton of a unit; returns the rule names per automaton node, in member order. */
function membership(analysis) {
    const { declarations, resolution } = analysis;
    const events = new Map();
    for (const symbol of resolution.globals) {
        if (symbol.kind === 'rule' && Array.isArray(symbol.events) && symbol.events.length > 0) {
            events.set(symbol.name, symbol.events[0].name);
        }
    }
    const byName = new Map();
    const byNode = new Map();
    for (const d of declarations) {
        if (d.kind !== 'Automaton') {
            continue;
        }
        // Only an automaton declared before this one can be its parent.
        const current = new Map(d.parent !== null && byName.has(d.parent) ? byName.get(d.parent) : []);
        for (const item of d.items) {
            const event = events.get(item.rule);
            if (event === undefined) {
                continue;
            }
            if (item.kind === 'Override') {
                for (const [name, bound] of current) {
                    if (bound === item.event) {
                        current.delete(name);
                    }
                }
                current.delete(item.rule);
                current.set(item.rule, event);
            } else if (!current.has(item.rule)) {
                current.set(item.rule, event);
            }
        }
        if (!byName.has(d.name)) {
            byName.set(d.name, current);
        }
        byNode.set(d, [...current.keys()]);
    }
    return byNode;
}

/**
 * Lists the code lenses of a unit.
 *
 * @param {object} analysis an analysis result
 * @returns {Array<object>} the lenses in source order. Each carries 'kind', 'anchor' (the span of the first token of the declaration, above which the lens stands), 'at' (the span of the declared name), and 'name'. A lens of kind 'references' carries 'uses', the number of uses within the unit, and 'shared', whether other units may use the declaration as well; a lens of kind 'members' carries 'rules', the names of the rules its automaton resolves to; a lens of kind 'dispatch' carries nothing more, since its wording needs the other units, and is absent from a source in a subdirectory of the definitions directory, which is never planned.
 */
function lenses(analysis) {
    const { tokens, resolution } = analysis;
    const members = membership(analysis);
    const planned = !(typeof analysis.context.origin === 'string' && analysis.context.origin.includes('/'));
    const policy = analysis.context.policy ?? null;
    const out = [];
    for (const symbol of resolution.globals) {
        // A symbol without a token here stands for a declaration of an imported source.
        if (symbol.nameAt < 0 || symbol.node === null) {
            continue;
        }
        const anchor = tokens.span(symbol.node.first);
        const at = tokens.span(symbol.nameAt);
        // The defining occurrence is not a use.
        out.push({ kind: 'references', anchor, at, name: symbol.name, uses: symbol.refs.length - 1, shared: symbol.kind !== 'automaton' });
        if (symbol.kind === 'rule') {
            const needed = requirements(analysis, symbol.node);
            if (needed !== null) {
                out.push({ kind: 'permissions', anchor, at, name: symbol.name, nodes: needed.nodes, missing: needed.missing });
            }
            out.push({ kind: 'simulate', anchor, at, name: symbol.name, ...simulation(analysis, symbol.node) });
        }
        if (symbol.kind === 'automaton') {
            // Only a planned unit arms automata, and only the configuration is known here.
            const armed = planned && policy !== null && typeof policy.armed === 'function' ? policy.armed(symbol.name) : null;
            out.push({ kind: 'members', anchor, at, name: symbol.name, rules: members.get(symbol.node) ?? [], armed });
            if (!(typeof analysis.context.origin === 'string' && analysis.context.origin.includes('/'))) {
                out.push({ kind: 'dispatch', anchor, at, name: symbol.name });
            }
        }
    }
    return out;
}

module.exports = { lenses, membership };