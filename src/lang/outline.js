'use strict';

/**
 * Outline of a compilation unit: one entry per declaration, with the parts of a declaration a reader navigates to as children.
 *
 * An entry carries a name, a detail text, a kind from a closed set, the token range it covers, and the token of its name. Names and details are source text and never empty where the editor requires a name.
 *
 * The module does not depend on the editor API.
 */

const DETAIL_LIMIT = 60;

/** Collapses whitespace runs and cuts a text to the detail limit. */
function abbreviate(text) {
    const flat = text.replace(/\s+/g, ' ').trim();
    return flat.length <= DETAIL_LIMIT ? flat : flat.slice(0, DETAIL_LIMIT - 3) + '...';
}

function textOf(tokens, node) {
    return abbreviate(tokens.text(node.first, node.last));
}

function entry(name, detail, kind, first, last, nameAt, children) {
    return { name, detail, kind, first, last, nameAt, children: children ?? [] };
}

function clause(tokens, keywordAt, expression) {
    return entry(tokens.lexeme(keywordAt), textOf(tokens, expression), 'clause', keywordAt, expression.last, keywordAt);
}

function entryOf(tokens, d) {
    switch (d.kind) {
        case 'Import':
            return entry(tokens.lexeme(d.nameAt), '', 'import', d.first, d.last, d.nameAt);
        case 'Const':
            return entry(d.name, textOf(tokens, d.type), 'constant', d.first, d.last, d.nameAt);
        case 'Schema':
            return entry(d.name, '', 'schema', d.first, d.last, d.nameAt,
                d.fields.map((f) => entry(f.name, textOf(tokens, f.type), 'field', f.first, f.last, f.nameAt)));
        case 'Matrix':
            return entry(d.name, textOf(tokens, d.schema) + '[' + d.rows.length + ']', 'matrix', d.first, d.last, d.nameAt);
        case 'Transform':
            return entry(d.name, textOf(tokens, d.from) + ' -> ' + textOf(tokens, d.to), 'function', d.first, d.last, d.nameAt);
        case 'Expand':
            return entry(textOf(tokens, d.application), '', 'expansion', d.first, d.last, d.nameAt);
        case 'Template':
            return entry(d.name, d.templateKind.toLowerCase() + ' <' + d.params.map((p) => textOf(tokens, p)).join(', ') + '>',
                'template', d.first, d.last, d.nameAt);
        case 'TemplateSpec':
            return entry(d.name + '<' + abbreviate(tokens.text(d.args[0].first, d.args[d.args.length - 1].last)) + '>',
                d.templateKind.toLowerCase(), 'template', d.first, d.last, d.nameAt);
        case 'Rule':
            return entry(d.name, '<' + d.events.join(', ') + '>' + (d.exclusive ? ' exclusive' : ''), 'rule', d.first, d.last, d.nameAt, [
                clause(tokens, d.triggerAt, d.trigger),
                clause(tokens, d.guardAt, d.guard),
                clause(tokens, d.verdictAt, d.verdict),
            ]);
        case 'Automaton': {
            const detail = [];
            if (d.parent !== null) {
                detail.push(': ' + d.parent);
            }
            if (d.priorityItem !== null) {
                detail.push('priority ' + d.priority);
            }
            return entry(d.name, detail.join(' '), 'automaton', d.first, d.last, d.nameAt, d.items.map((item) => item.kind === 'Use'
                ? entry(item.rule, '', 'use', item.first, item.last, item.ruleAt)
                : entry(item.rule, 'override<' + item.event + '>', 'override', item.first, item.last, item.ruleAt)));
        }
        default:
            throw new Error('no outline entry for declaration kind ' + d.kind);
    }
}

/**
 * Builds the outline of a unit.
 *
 * @param {import('./tokens').TokenBuffer} tokens the token buffer
 * @param {Array<object>} declarations the declaration nodes of the unit
 * @returns {Array<{name: string, detail: string, kind: string, first: number, last: number, nameAt: number, children: Array<object>}>} the entries, in source order
 */
function outline(tokens, declarations) {
    return declarations.map((d) => entryOf(tokens, d));
}

module.exports = { outline };