'use strict';

/**
 * Navigation over a resolved unit: the symbol at a position, its definition, its occurrences, and the keywords that form the frame of a construct.
 *
 * Positions are one-based lines and columns in UTF-16 code units. A position directly behind a name belongs to the name, as a caret does.
 *
 * The module does not depend on the editor API.
 */

const { span } = require('./diagnostics');
const { tokenAt, pathAt } = require('./locate');
const { TokenKind: K } = require('./tokens');

/**
 * Finds the symbol a position denotes.
 *
 * @param {object} analysis an analysis result
 * @param {number} line one-based line
 * @param {number} column one-based column
 * @returns {{index: number, symbol: object}|null} the token of the occurrence and its symbol, or null when the position names nothing
 */
function symbolAt(analysis, line, column) {
    const { tokens, resolution } = analysis;
    const index = tokenAt(tokens, line, column, true);
    if (index < 0) {
        return null;
    }
    const symbol = resolution.symbolAt(index);
    if (symbol !== null) {
        return { index, symbol };
    }
    // A caret between a name and the token that follows it at once, as in 'f(', stands on the following token; the name before it is the one meant.
    if (index > 0 && tokens.line(index) === line && tokens.column(index) === column
        && tokens.endLine(index - 1) === line && tokens.endColumn(index - 1) === column) {
        const before = resolution.symbolAt(index - 1);
        if (before !== null) {
            return { index: index - 1, symbol: before };
        }
    }
    return null;
}

/**
 * Returns the span of the definition of the symbol at a position.
 *
 * @param {object} analysis an analysis result
 * @param {number} line one-based line
 * @param {number} column one-based column
 * @returns {object|null} the span of the defining name, or null when the position names nothing or names a built-in
 */
function definition(analysis, line, column) {
    const hit = symbolAt(analysis, line, column);
    return hit === null || hit.symbol.nameAt < 0 ? null : analysis.tokens.span(hit.symbol.nameAt);
}

/**
 * Returns the spans of the occurrences of the symbol at a position, in source order.
 *
 * @param {object} analysis an analysis result
 * @param {number} line one-based line
 * @param {number} column one-based column
 * @param {boolean} includeDeclaration whether the defining occurrence is listed
 * @returns {Array<object>} the spans; empty when the position names nothing
 */
function references(analysis, line, column, includeDeclaration) {
    const hit = symbolAt(analysis, line, column);
    if (hit === null) {
        return [];
    }
    return hit.symbol.refs.filter((at) => includeDeclaration || at !== hit.symbol.nameAt).map((at) => analysis.tokens.span(at));
}

/** Returns the index of the '=>' that follows an expression ending at a token. Closing parentheses of a grouped expression may stand between the two. */
function arrowAfter(tokens, last) {
    let i = last + 1;
    while (tokens.kind(i) === K.RPAREN) {
        i++;
    }
    return tokens.kind(i) === K.FATARROW ? i : -1;
}

/** Returns the tokens that form the frame of a node, or an empty list for a node without one. */
function keywordsOf(tokens, node) {
    switch (node.kind) {
        case 'Select':
            return [node.first, ...node.branches.map((b) => arrowAfter(tokens, b.cond.last)), node.otherwiseAt, node.otherwiseAt + 1];
        case 'Match':
            // The token behind a pattern is the 'where' of an arm guard or the arrow of the arm.
            return [node.first, ...node.arms.flatMap((arm) => arm.guard === null
                ? [arm.pattern.last + 1]
                : [arm.pattern.last + 1, arrowAfter(tokens, arm.guard.last)])];
        case 'Rule':
            return [node.first, ...(node.exclusive ? [node.nameAt + 1] : []), node.triggerAt - 2, node.triggerAt, node.guardAt,
                node.verdictAt - 1, node.verdictAt];
        case 'Automaton':
            return [node.first, ...(node.priorityItem === null ? [] : [node.priorityItem.first]),
                ...node.items.flatMap((item) => item.kind === 'Override' ? [item.first, item.ruleAt - 1] : [item.first])];
        default:
            return [];
    }
}

/**
 * Returns what to highlight for a position: every occurrence of the symbol it names, or, on a keyword that frames a construct, every keyword of that frame.
 *
 * @param {object} analysis an analysis result
 * @param {number} line one-based line
 * @param {number} column one-based column
 * @returns {Array<{span: object, kind: string}>} the highlights in source order; 'kind' is 'write' for a definition, 'read' for a use, and 'text' for a keyword
 */
function highlights(analysis, line, column) {
    const { tokens, declarations } = analysis;
    const hit = symbolAt(analysis, line, column);
    if (hit !== null) {
        return hit.symbol.refs.map((at) => ({ span: tokens.span(at), kind: at === hit.symbol.nameAt ? 'write' : 'read' }));
    }
    const index = tokenAt(tokens, line, column, true);
    if (index < 0) {
        return [];
    }
    // The innermost construct that owns the keyword wins, so a 'select' inside a rule highlights its own frame.
    const chain = pathAt(declarations, index);
    for (let i = chain.length - 1; i >= 0; i--) {
        const keywords = keywordsOf(tokens, chain[i].node).filter((at) => at >= 0);
        if (keywords.includes(index)) {
            return keywords.sort((a, b) => a - b).map((at) => ({ span: tokens.span(at), kind: 'text' }));
        }
    }
    return [];
}

/**
 * Returns where a position leads outside its unit: the definition of an imported name, or the source an import path names.
 *
 * @param {object} analysis an analysis result
 * @param {number} line one-based line
 * @param {number} column one-based column
 * @returns {{file: string, span: object}|null} the file as the loader of the context named it and the span inside it, or null when the position leads to no other source
 */
function origin(analysis, line, column) {
    const { tokens } = analysis;
    const index = tokenAt(tokens, line, column, true);
    if (index >= 0 && tokens.kind(index) === K.TEXT) {
        const link = analysis.imports.find((record) => record.node.nameAt === index);
        return link !== undefined && link.status === 'ok' ? { file: link.file, span: span(1, 1, 1, 1) } : null;
    }
    const hit = symbolAt(analysis, line, column);
    return hit === null || !hit.symbol.origin ? null : { file: hit.symbol.origin.file, span: hit.symbol.origin.span };
}

/** Node kinds that may stand between a field and the alternatives of its value. */
const BRANCHING = new Set(['Select', 'Branch', 'Match', 'Arm', 'Where']);

/** Returns the layout key a text token states as the layout of a sanction, or null when the token is no such key. */
function layoutKeyAt(analysis, index) {
    const chain = pathAt(analysis.declarations, index);
    const leaf = chain.length === 0 ? null : chain[chain.length - 1].node;
    if (leaf === null || leaf.kind !== 'TextLit') {
        return null;
    }
    let i = chain.length - 2;
    while (i >= 1 && BRANCHING.has(chain[i].node.kind)) {
        i--;
    }
    if (i < 1 || chain[i].node.kind !== 'FieldInit' || chain[i].node.name !== 'layout') {
        return null;
    }
    const owner = chain[i - 1].node;
    if (owner.kind !== 'RecordLit') {
        return null;
    }
    const type = analysis.types.typeOf(owner);
    const named = owner.target !== null && owner.target.kind === 'NameRef' && owner.target.name === 'Sanction';
    const key = named || (type !== null && type.tag === 'rec' && type.name === 'Sanction') ? leaf.value.trim() : '';
    return key === '' ? null : key;
}

/**
 * Returns where the registry behind a position defines what the position cites: the entry of a rule identifier in the rule file, or the definition of the layout a sanction is issued under. A layout is looked up the way the layouts are assembled: the layout file first, then the units in order of name, the first producer of the key prevailing.
 *
 * @param {object} analysis an analysis result; its context names the data files under 'files'
 * @param {number} line one-based line
 * @param {number} column one-based column
 * @returns {{file: (string|null), unit: (string|null), span: object}|null} the file and the span of the definition; for a layout another unit of the definitions directory stamps, 'unit' is the name of that unit and the span is its start; for an expansion of this unit both are null and the span is that of the expansion keyword; null when the position cites nothing that is found
 */
function registry(analysis, line, column) {
    const { tokens, context, evaluation, imports } = analysis;
    const index = tokenAt(tokens, line, column, true);
    if (index < 0) {
        return null;
    }
    const files = context.files ?? null;
    const start = span(1, 1, 1, 1);
    if (tokens.kind(index) === K.RULE_ID) {
        const rule = context.rules instanceof Map ? context.rules.get(tokens.lexeme(index)) : undefined;
        return rule === undefined || files === null || typeof files.rules !== 'string'
            ? null : { file: files.rules, unit: null, span: span(rule.line, 1, rule.line, 1) };
    }
    const key = tokens.kind(index) === K.TEXT ? layoutKeyAt(analysis, index) : null;
    if (key === null) {
        return null;
    }
    if (context.layouts instanceof Map && context.layouts.has(key)) {
        const at = files !== null && files.layoutLines instanceof Map ? files.layoutLines.get(key) : undefined;
        return at === undefined || typeof files.layouts !== 'string' ? null : { file: files.layouts, unit: null, span: span(at, 1, at, 1) };
    }
    const own = () => {
        for (const link of imports) {
            const unit = link.units.find((candidate) => candidate.layouts.some((definition) => definition.key === key));
            if (unit !== undefined) {
                return { file: unit.file, unit: null, span: start };
            }
        }
        const stamped = evaluation === null ? undefined : evaluation.layouts.find((layout) => layout.value.fields[0].value === key);
        return stamped === undefined ? null : { file: null, unit: null, span: tokens.span(stamped.node.first) };
    };
    const producers = (context.siblings ?? []).map((sibling) => ({
        name: sibling.name,
        find: () => (sibling.layouts.some((definition) => definition.key === key) ? { file: null, unit: sibling.name, span: start } : null),
    }));
    producers.push({ name: context.origin ?? '', find: own });
    producers.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const producer of producers) {
        const found = producer.find();
        if (found !== null) {
            return found;
        }
    }
    return null;
}

module.exports = { symbolAt, definition, origin, registry, references, highlights };