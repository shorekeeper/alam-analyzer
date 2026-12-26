'use strict';

/**
 * Inline annotations of a unit.
 *
 * From type checking: the type of every lambda parameter and binding, shown behind its name, and the schema field of every matrix cell, shown before the cell. From the values the analysis computed: the value of a constant whose initializer is not written as a literal; the span or the ladder a layout supplies where a sanction under it states the permanent term, and the ladder it applies where the sanction states escalation steps; the body an instantiation selects when its template has specialisations. For reading long forms: the parameter name before each argument of a constructor or a template that takes two or more, and the kind and name of a rule, an automaton, a schema, or a matrix behind its closing brace when the declaration is long.
 *
 * What a layout supplies is known only in a verified unit whose layouts are known, and only for a sanction that names one layout. Positions are one-based lines and columns in UTF-16 code units.
 *
 * The module does not depend on the editor API.
 */

const { viewOf } = require('./binding');
const duration = require('./duration');
const { leavesOf, pathOf } = require('./emphasis');
const { children } = require('./locate');
const { TEMPORAL } = require('./measures');
const { selection, specText } = require('./select');
const { TokenKind: K } = require('./tokens');

/** Initializer kinds that show their value as written. */
const WRITTEN = new Set(['IntLit', 'RealLit', 'BoolLit', 'DurLit', 'TextLit', 'RuleLit', 'PathRef', 'ListLit', 'RecordLit', 'Lambda']);

/** Word shown behind the closing brace of each declaration kind that ends in one. */
const CLOSERS = new Map([['Rule', 'rule'], ['Automaton', 'automaton'], ['Schema', 'schema'], ['Matrix', 'matrix']]);

/** Fewest lines between the start of a declaration and its closing brace for the brace to be labelled. */
const TALL = 12;

/** Longest text value shown behind a constant. */
const MAX_TEXT = 40;

/** Renders a scalar value in the notation of the language; null for a value that is not shown. */
function scalarText(v) {
    switch (v.tag) {
        case 'int': return String(v.value);
        case 'dur': return duration.format(v.millis);
        case 'bool': return v.value ? 'true' : 'false';
        case 'real': return Number.isInteger(v.value) ? v.value.toFixed(1) : String(v.value);
        case 'text': return v.value.length <= MAX_TEXT ? JSON.stringify(v.value) : null;
        case 'ruleid': return v.id;
        case 'variant': return v.fields.length === 0 ? v.sum.name + '::' + v.ctor : null;
        default: return null;
    }
}

function termText(term) {
    return term.permanent ? 'permanent' : duration.format(term.millis);
}

/**
 * Lists the inline annotations of a unit.
 *
 * @param {object} analysis an analysis result
 * @returns {Array<{line: number, column: number, label: string, kind: string}>} the annotations in source order; 'kind' is 'type' for a label that follows a name, 'parameter' for a label that precedes a value, and 'value' for a label that follows what it was computed from
 */
function inlay(analysis) {
    const { tokens, declarations, resolution, types, evaluation, verification, context, stamped } = analysis;
    const out = types.hints.map((hint) => (hint.kind === 'type'
        ? { line: tokens.endLine(hint.at), column: tokens.endColumn(hint.at), label: ': ' + hint.text, kind: 'type' }
        : { line: tokens.line(hint.at), column: tokens.column(hint.at), label: hint.text + ':', kind: 'parameter' }));
    const seen = new Set();
    const after = (at, label) => {
        // One literal reached through several instantiations is recorded several times; a label is shown once.
        const id = at + ':' + label;
        if (!seen.has(id)) {
            seen.add(id);
            out.push({ line: tokens.endLine(at), column: tokens.endColumn(at), label, kind: 'value' });
        }
    };
    const named = (arg, name) => {
        // An argument that is the name of its parameter says so already.
        if (!(arg.kind === 'NameRef' && arg.name === name)) {
            out.push({ line: tokens.line(arg.first), column: tokens.column(arg.first), label: name + ':', kind: 'parameter' });
        }
    };

    for (const d of declarations) {
        if (d.kind === 'Const' && evaluation !== null && !WRITTEN.has(d.init.kind) && evaluation.constants.has(d.name)) {
            const text = scalarText(evaluation.constants.get(d.name));
            if (text !== null && text !== tokens.text(d.init.first, d.init.last)) {
                after(d.init.last, '= ' + text);
            }
        }
        const word = CLOSERS.get(d.kind);
        if (word !== undefined && tokens.kind(d.last) === K.RBRACE && tokens.line(d.last) - tokens.line(d.first) >= TALL) {
            after(d.last, word + ' ' + d.name);
        }
    }

    const work = [...declarations];
    while (work.length > 0) {
        const node = work.pop();
        if (node.kind === 'Call' && node.args.length >= 2 && node.callee.kind === 'PathRef' && node.callee.segments.length === 2) {
            const symbol = resolution.symbolAt(node.callee.segmentAts[1]);
            if (symbol !== null && symbol.kind === 'constructor' && symbol.subject.ctor.fields.length === node.args.length) {
                node.args.forEach((arg, i) => named(arg, symbol.subject.ctor.fields[i].name));
            }
        } else if (node.kind === 'Instantiate' && node.target.kind === 'NameRef') {
            const template = resolution.symbolAt(node.target.at);
            if (template !== null && template.kind === 'template' && node.args.length >= 2 && template.params.length === node.args.length) {
                node.args.forEach((arg, i) => named(arg, template.params[i].name));
            }
            const chosen = selection(analysis, node);
            const close = node.args[node.args.length - 1].last + 1;
            // A template without specialisations has one body, which needs no naming.
            if (chosen !== null && chosen.template.specs.length > 0 && tokens.kind(close) === K.GT) {
                after(close, chosen.spec === null ? '-> primary' : '-> <' + specText(tokens, chosen.spec) + '>');
            }
        }
        for (const child of children(node)) {
            work.push(child.node);
        }
    }

    const view = verification ? viewOf(context, { name: context.origin ?? '', ...stamped }) : null;
    for (const use of view === null ? [] : verification.uses) {
        const layout = use.keys.length === 1 ? view.layouts.get(use.keys[0]) : undefined;
        if (layout === undefined || layout === null) {
            continue;
        }
        const leaves = (name) => {
            const init = use.lit.fields.find((f) => f.name === name);
            return init === undefined ? [] : leavesOf(init.value);
        };
        const is = (leaf, root, ctor) => {
            const path = pathOf(leaf);
            return path !== null && path.segments[0] === root && path.segments[1] === ctor;
        };
        const ladder = layout.escalation.map(termText).join(', ');
        const stepped = leaves('escalation').filter((leaf) => is(leaf, 'Escalation', 'Steps'));
        for (const leaf of stepped) {
            after(leaf.last, ladder === '' ? '-> no ladder' : '-> ' + ladder);
        }
        // The ladder replaces the declared span when escalation is engaged, by the layout itself or by the descriptor; which rung applies is decided by precedent at issuance.
        const engaged = ladder !== '' && (layout.annotations.includes('escalate') || stepped.length > 0);
        const spanless = use.measures.length > 0 && use.measures.every((measure) => TEMPORAL[measure] !== 'TEMPORAL');
        if (layout.duration !== null && !spanless) {
            for (const leaf of leaves('duration')) {
                if (is(leaf, 'Duration', 'Permanent')) {
                    after(pathOf(leaf).segmentAts[1], '-> ' + (engaged ? ladder : termText(layout.duration)));
                }
            }
        }
    }
    return out.sort((a, b) => a.line - b.line || a.column - b.column);
}

module.exports = { inlay, scalarText };