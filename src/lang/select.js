'use strict';

/**
 * The body a template instantiation selects, where that is decidable from the text of the unit.
 *
 * Selection follows evaluation: the specialisations are tried in declaration order, a fixed argument matches by value equality, a range argument by its inclusive bounds, the wildcard matches anything, and the first specialisation whose every argument matches is selected; the primary body is selected when none does. An argument is known here when it is a literal, a constructor path, a constructor applied to known arguments, a list of known items, or a constant of the unit that evaluated. An instantiation with any other argument, such as a parameter of an enclosing template, is not decided.
 *
 * The module does not depend on the editor API.
 */

const { V, equal, compare } = require('./evaluate');
const { tokenAt, pathAt } = require('./locate');

/** Reduces an expression to a value without an environment; null when the expression is not known here. */
function staticValue(analysis, e) {
    const { resolution, evaluation } = analysis;
    const ctorAt = (path) => {
        const symbol = path.kind === 'PathRef' && path.segments.length === 2 ? resolution.symbolAt(path.segmentAts[1]) : null;
        return symbol !== null && symbol.kind === 'constructor' ? symbol.subject : null;
    };
    switch (e.kind) {
        case 'IntLit': return V.int(e.value);
        case 'RealLit': return V.real(e.value);
        case 'BoolLit': return V.bool(e.value);
        case 'DurLit': return V.dur(e.millis);
        case 'TextLit': return V.text(e.value);
        case 'RuleLit': return V.ruleId(e.id);
        case 'PathRef': {
            const found = ctorAt(e);
            return found !== null && found.ctor.fields.length === 0 ? V.variant(found.sum, found.ctor.name, []) : null;
        }
        case 'Call': {
            const found = ctorAt(e.callee);
            if (found === null || found.ctor.fields.length === 0 || found.ctor.fields.length !== e.args.length) {
                return null;
            }
            const args = e.args.map((arg) => staticValue(analysis, arg));
            return args.includes(null) ? null : V.variant(found.sum, found.ctor.name, args);
        }
        case 'ListLit': {
            const items = e.items.map((item) => staticValue(analysis, item));
            return items.includes(null) ? null : V.list(items);
        }
        case 'NameRef': {
            const symbol = resolution.symbolAt(e.at);
            return symbol !== null && symbol.kind === 'constant' && evaluation !== null ? evaluation.constants.get(e.name) ?? null : null;
        }
        default:
            return null;
    }
}

/**
 * Decides which body an instantiation selects.
 *
 * @param {object} analysis an analysis result
 * @param {object} node an instantiation node
 * @returns {{template: object, spec: (object|null)}|null} the template symbol and the selected specialisation node, null in its place for the primary body; null when the node instantiates no template declared in the unit or the selection is not decidable
 */
function selection(analysis, node) {
    if (node.kind !== 'Instantiate' || node.target.kind !== 'NameRef') {
        return null;
    }
    const template = analysis.resolution.symbolAt(node.target.at);
    if (template === null || template.kind !== 'template' || template.node === null || node.args.length !== template.params.length) {
        return null;
    }
    if (template.specs.length === 0) {
        return { template, spec: null };
    }
    const args = node.args.map((arg) => staticValue(analysis, arg));
    if (args.includes(null)) {
        return null;
    }
    for (const spec of template.specs) {
        // A specialisation of another arity is a fault of the unit; nothing is decided over it.
        if (spec.args.length !== args.length) {
            return null;
        }
        let matches = true;
        for (let k = 0; k < spec.args.length && matches; k++) {
            const arg = spec.args[k];
            if (arg.kind === 'AnySpec') {
                continue;
            }
            if (arg.kind === 'GivenSpec') {
                const given = staticValue(analysis, arg.value);
                if (given === null) {
                    return null;
                }
                matches = equal(given, args[k]);
                continue;
            }
            const lo = staticValue(analysis, arg.lo);
            const hi = staticValue(analysis, arg.hi);
            const low = lo === null ? null : compare(lo, args[k]);
            const high = hi === null ? null : compare(args[k], hi);
            if (low === null || high === null) {
                return null;
            }
            matches = low <= 0 && high <= 0;
        }
        if (matches) {
            return { template, spec };
        }
    }
    return { template, spec: null };
}

/**
 * Renders the arguments of a specialisation as written.
 *
 * @param {import('./tokens').TokenBuffer} tokens the token buffer
 * @param {object} spec a specialisation node
 * @returns {string} the argument list without its angle brackets, on one line
 */
function specText(tokens, spec) {
    return tokens.text(spec.args[0].first, spec.args[spec.args.length - 1].last).replace(/\s+/g, ' ').trim();
}

/**
 * Returns where the body selected by the instantiation at a position is declared.
 *
 * @param {object} analysis an analysis result
 * @param {number} line one-based line
 * @param {number} column one-based column
 * @returns {object|null} the span of the template name in the selected specialisation; null when the position is not the template name of an instantiation, the selection is not decidable, or the primary body is selected
 */
function selectedAt(analysis, line, column) {
    const { tokens, declarations } = analysis;
    const index = tokenAt(tokens, line, column, true);
    if (index < 0) {
        return null;
    }
    const chain = pathAt(declarations, index);
    for (let i = chain.length - 1; i >= 0; i--) {
        const node = chain[i].node;
        if (node.kind === 'Instantiate' && node.target.kind === 'NameRef' && node.target.at === index) {
            const chosen = selection(analysis, node);
            return chosen === null || chosen.spec === null ? null : tokens.span(chosen.spec.nameAt);
        }
    }
    return null;
}

module.exports = { selection, specText, selectedAt };