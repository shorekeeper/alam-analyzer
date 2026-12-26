'use strict';

/**
 * The command surface a sanction descriptor materialises to, as far as it is statically known.
 *
 * The rendering follows the plugin: a non-blank layout becomes the layout selector; every cited rule a count directive; the measure a measure directive without a layout and a commutation beside one; a fixed duration the duration override; escalation steps the escalate directive; staff attribution an as directive; each annotation its token, the reason annotation the reason override; a forced dry run the dry-run directive. System attribution adds nothing here: the engine attributes such a sanction to its system actor by itself. A field with several alternatives is rendered as a group of them, a dash standing for an alternative that adds nothing, and what depends on the event as a question mark.
 *
 * The module does not depend on the editor API.
 */

const { CTOR_NAMES } = require('./annotations');
const duration = require('./duration');
const { tokenAt, pathAt } = require('./locate');

/** Text values written without quotes; any other text is quoted, so its extent stays visible. */
const PLAIN = /^[A-Za-z0-9_.:\/#-]+$/;

/** Renders one parameter value; a value that depends on the event is a question mark. */
function arg(v) {
    if (v === null || v === undefined) {
        return '?';
    }
    switch (v.tag) {
        case 'text': return PLAIN.test(v.value) ? v.value : JSON.stringify(v.value);
        case 'int': return String(v.value);
        case 'dur': return duration.format(v.millis);
        case 'ruleid': return v.id;
        default: return '?';
    }
}

/** Renders the alternatives of one field through a renderer of its terms. */
function group(fact, render) {
    const seen = [];
    for (const term of fact.terms) {
        const text = term === null ? '?' : render(term);
        if (!seen.includes(text)) {
            seen.push(text);
        }
    }
    if (fact.dynamic && !seen.includes('?')) {
        seen.push('?');
    }
    if (seen.length <= 1) {
        return seen[0] ?? '';
    }
    return '(' + seen.map((text) => (text === '' ? '-' : text)).join(' | ') + ')';
}

function layoutText(term) {
    if (term.value === undefined || term.value.tag !== 'text') {
        return '?';
    }
    const key = term.value.value.trim();
    return key === '' ? '' : '::' + key;
}

function annotationText(item) {
    if (item === null || item.ctor === undefined) {
        return '?';
    }
    if (item.ctor === 'Reason') {
        return 'reason=' + arg(item.args[0]);
    }
    const name = CTOR_NAMES[item.ctor];
    if (name === undefined) {
        return '?';
    }
    return item.args.length === 0 ? '@' + name : '@' + name + '(' + arg(item.args[0]) + ')';
}

/** Finds the sanction literal whose brace or target name a token is. */
function literalAt(analysis, index) {
    const chain = pathAt(analysis.declarations, index);
    for (let i = chain.length - 1; i >= 0 && i >= chain.length - 2; i--) {
        const node = chain[i].node;
        if (node.kind !== 'RecordLit') {
            continue;
        }
        const named = node.target !== null && node.target.kind === 'NameRef' && node.target.at === index;
        if (node.at !== index && !named) {
            continue;
        }
        const type = analysis.types.typeOf(node);
        return type !== null && type.tag === 'rec' && type.name === 'Sanction' ? node : null;
    }
    return null;
}

/**
 * Renders the command surface of the sanction literal at a position.
 *
 * @param {object} analysis an analysis result
 * @param {number} line one-based line
 * @param {number} column one-based column
 * @returns {{span: object, text: string}|null} the span of the brace of the literal and the rendered surface; null when the position is neither the brace nor the target name of a sanction literal verification reached
 */
function surface(analysis, line, column) {
    const { tokens, verification } = analysis;
    if (!verification) {
        return null;
    }
    const index = tokenAt(tokens, line, column, false);
    const lit = index < 0 ? null : literalAt(analysis, index);
    if (lit === null) {
        return null;
    }
    const facts = {};
    for (const name of ['layout', 'cite', 'measure', 'duration', 'escalation', 'attribution', 'annotations', 'dry_run']) {
        const init = lit.fields.find((f) => f.name === name);
        const fact = init === undefined ? null : verification.factOf(init);
        if (fact === null) {
            return null;
        }
        facts[name] = fact;
    }
    // The measure travels as a commutation beside a layout; where the layout varies between present and absent, both directives are named.
    const keys = facts.layout.terms.map((term) => (term === null ? '?' : layoutText(term)));
    const settled = !facts.layout.dynamic && !keys.includes('?');
    const directive = settled && keys.every((key) => key === '') ? 'measure' : settled && !keys.includes('') ? 'commute' : 'measure|commute';
    const parts = [
        '<target>',
        group(facts.layout, layoutText),
        group(facts.cite, (term) => (term.items === undefined ? '?'
            : term.items.map((item) => '@count(' + (item !== null && item.value !== undefined ? arg(item.value) : '?') + ')').join(' '))),
        group(facts.measure, (term) => (term.ctor === undefined ? '?' : '@' + directive + '(' + term.ctor + ')')),
        group(facts.duration, (term) => (term.ctor === 'Fixed' ? 'duration=' + arg(term.args[0]) : term.ctor === 'Permanent' ? '' : '?')),
        group(facts.escalation, (term) => (term.ctor === 'Steps' ? '@escalate' : term.ctor === 'None' ? '' : '?')),
        group(facts.attribution, (term) => (term.ctor === 'Staff' ? '@as(' + arg(term.args[0]) + ')' : term.ctor === 'System' ? '' : '?')),
        group(facts.annotations, (term) => (term.items === undefined ? '?' : term.items.map(annotationText).join(' '))),
        group(facts.dry_run, (term) => (term.ctor === 'Forced' ? '@dry-run' : term.ctor === 'InheritSafety' ? '' : '?')),
    ];
    return { span: tokens.span(lit.at), text: parts.filter((part) => part !== '').join(' ') };
}

module.exports = { surface };