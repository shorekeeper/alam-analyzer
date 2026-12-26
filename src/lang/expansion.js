'use strict';

/**
 * What a construct expands to, as text: the body a template instantiation selects with its arguments in place, and the layouts an expansion stamps.
 *
 * A template instance is rendered from the source of the selected body, each occurrence of a parameter replaced by the source of its argument, an operator expression in parentheses. Instantiations inside the body are left as written. The instance is rendered only where {@link module:lang/select} decides the selection.
 *
 * An expansion is rendered from the layout records evaluation stamped for it, in the notation of the layout file, so the text can be compared with that file or moved into it; the rules an expansion yields are listed as comments. Evaluation runs only over a unit without errors, so only there an expansion is rendered.
 *
 * The module does not depend on the editor API.
 */

const { CTOR_NAMES } = require('./annotations');
const duration = require('./duration');
const { tokenAt, pathAt } = require('./locate');
const { selection, specText } = require('./select');

/** Layout keys written without quotes. */
const PLAIN_KEY = /^[A-Za-z0-9_-]+$/;

function flat(text) {
    return text.replace(/\s+/g, ' ').trim();
}

/** Renders the selected body of an instantiation with the arguments in place of the parameters. */
function instanceText(analysis, node, chosen) {
    const { tokens, resolution } = analysis;
    const body = chosen.spec === null ? chosen.template.node.body : chosen.spec.body;
    const base = tokens.start(body.first);
    let text = tokens.text(body.first, body.last);
    // A name that a lambda or a binding of the body shadows resolves to another symbol and is left alone.
    for (let i = body.last; i >= body.first; i--) {
        const symbol = resolution.symbolAt(i);
        const k = symbol === null ? -1 : chosen.template.params.indexOf(symbol);
        if (k < 0) {
            continue;
        }
        const arg = node.args[k];
        const written = tokens.text(arg.first, arg.last);
        const piece = arg.kind === 'Binary' || arg.kind === 'Unary' ? '(' + written + ')' : written;
        text = text.slice(0, tokens.start(i) - base) + piece + text.slice(tokens.end(i) - base);
    }
    // The later lines of the body keep the indentation of their declaration; that much is taken off.
    const lineStart = base - tokens.column(body.first) + 1;
    const lead = /^[ \t]*/.exec(tokens.source.slice(lineStart, base))[0];
    return text.split('\n').map((line, i) => (i > 0 && line.startsWith(lead) ? line.slice(lead.length) : line)).join('\n') + '\n';
}

function paramText(v) {
    return v.tag === 'text' ? v.value : v.tag === 'int' ? String(v.value) : v.tag === 'dur' ? duration.format(v.millis) : '?';
}

function rungText(rung) {
    return rung.ctor === 'Permanent' ? 'permanent' : duration.format(rung.fields[0].millis);
}

/** Renders one stamped layout record as an entry of the layout file. */
function layoutLines(value) {
    const [key, rule, reason, measure, term, escalation, annotations] = value.fields;
    const lines = [
        '  ' + (PLAIN_KEY.test(key.value) ? key.value : JSON.stringify(key.value)) + ':',
        '    rule: ' + JSON.stringify(rule.id),
        '    reason: ' + JSON.stringify(reason.value),
        '    measure: ' + measure.ctor,
    ];
    // Only a fixed term lowers to a declared duration; the permanent term lowers to its absence.
    if (term.ctor === 'Fixed') {
        lines.push('    duration: ' + duration.format(term.fields[0].millis));
    }
    if (escalation.ctor === 'Steps') {
        lines.push('    escalation: [ ' + escalation.fields[0].items.map((rung) => JSON.stringify(rungText(rung))).join(', ') + ' ]');
    }
    if (annotations.items.length > 0) {
        lines.push('    annotations:');
        for (const a of annotations.items) {
            const name = CTOR_NAMES[a.ctor] ?? a.ctor.toLowerCase();
            lines.push('      - ' + JSON.stringify('@' + name + (a.fields.length === 0 ? '' : '(' + paramText(a.fields[0]) + ')')));
        }
    }
    return lines;
}

/** Renders what an expansion declaration stamped; null when it stamped nothing that is known. */
function stampedText(analysis, d) {
    const { evaluation } = analysis;
    if (evaluation === null) {
        return null;
    }
    const lines = evaluation.expandedRules.filter((rule) => rule.node === d)
        .map((rule) => '# rule ' + rule.name + ' <' + rule.events.map((e) => e.name).join(', ') + '>');
    const stamped = evaluation.layouts.filter((layout) => layout.node === d);
    if (stamped.length > 0) {
        lines.push('layouts:');
        for (const layout of stamped) {
            lines.push(...layoutLines(layout.value));
        }
    }
    return lines.length === 0 ? null : lines.join('\n') + '\n';
}

/**
 * Renders what the construct at a position expands to.
 *
 * @param {object} analysis an analysis result
 * @param {number} line one-based line
 * @param {number} column one-based column
 * @returns {{kind: string, title: string, text: string}|null} 'kind' is 'template' for the body of a template instance, in the notation of the language, and 'layouts' for what an expansion stamps, in the notation of the layout file; 'title' quotes the construct on one line; null when the position lies in neither, or the construct cannot be rendered
 */
function expansionAt(analysis, line, column) {
    const { tokens, declarations } = analysis;
    const index = tokenAt(tokens, line, column, true);
    if (index < 0) {
        return null;
    }
    const chain = pathAt(declarations, index);
    for (let i = chain.length - 1; i >= 0; i--) {
        const node = chain[i].node;
        const chosen = node.kind === 'Instantiate' ? selection(analysis, node) : null;
        if (chosen !== null) {
            return {
                kind: 'template',
                title: flat(tokens.text(node.first, node.last)) + ' -> ' + (chosen.spec === null ? 'primary' : '<' + specText(tokens, chosen.spec) + '>'),
                text: instanceText(analysis, node, chosen),
            };
        }
    }
    const d = chain.length === 0 ? null : chain[0].node;
    if (d !== null && d.kind === 'Expand') {
        const text = stampedText(analysis, d);
        return text === null ? null : { kind: 'layouts', title: flat(tokens.text(d.first, d.application.last)), text };
    }
    return null;
}

module.exports = { expansionAt };