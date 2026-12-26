'use strict';

/**
 * Hierarchies of a unit: the derivation of automata, and the instantiation of templates.
 *
 * An automaton derives from the parent it names; a parent is declared in the same unit, since automata are not imported. A declaration calls a template when it instantiates it anywhere in its body, the bodies of the specialisations of a template counting as its own. An item carries the kind and the name of a declaration, the span of the declaration, and the span of its name. Both hierarchies are read from the syntax tree and the name resolution of one unit; instantiations in other units are not listed.
 *
 * The module does not depend on the editor API.
 */

const { children, spanOf } = require('./locate');
const { symbolAt } = require('./navigate');

/** Kinds of the declarations that may instantiate a template. */
const CALLING = new Set(['constant', 'matrix', 'transform', 'template', 'rule']);

function itemOf(tokens, symbol) {
    return { kind: symbol.kind, name: symbol.name, span: spanOf(tokens, symbol.node.first, symbol.node.last), at: tokens.span(symbol.nameAt) };
}

/** Returns the template instantiations inside the bodies of a declared symbol, in source order. */
function instantiations(analysis, symbol) {
    const out = [];
    const work = symbol.kind === 'template' ? [symbol.node, ...symbol.specs] : [symbol.node];
    while (work.length > 0) {
        const node = work.pop();
        if (node.kind === 'Instantiate' && node.target.kind === 'NameRef') {
            const template = analysis.resolution.symbolAt(node.target.at);
            if (template !== null && template.kind === 'template') {
                out.push({ template, at: node.target.at });
            }
        }
        for (const child of children(node)) {
            work.push(child.node);
        }
    }
    return out.sort((a, b) => a.at - b.at);
}

function declared(analysis, name, kind) {
    return analysis.resolution.globals.find((g) => g.name === name && g.node !== null && g.nameAt >= 0 && (kind === undefined || g.kind === kind)) ?? null;
}

/**
 * Finds the declaration of a kind that a position names.
 *
 * @param {object} analysis an analysis result
 * @param {number} line one-based line
 * @param {number} column one-based column
 * @param {string} kind 'automaton' or 'template'
 * @returns {{kind: string, name: string, span: object, at: object}|null} the item, or null when the position names no declaration of that kind of this unit
 */
function itemAt(analysis, line, column, kind) {
    const hit = symbolAt(analysis, line, column);
    return hit === null || hit.symbol.kind !== kind || hit.symbol.node === null || hit.symbol.nameAt < 0 ? null : itemOf(analysis.tokens, hit.symbol);
}

/** Returns the automaton an automaton derives from, as a list of at most one item. */
function parents(analysis, name) {
    const own = declared(analysis, name, 'automaton');
    const parent = own === null || own.node.parent === null ? null : declared(analysis, own.node.parent, 'automaton');
    return parent === null ? [] : [itemOf(analysis.tokens, parent)];
}

/** Returns the automata that derive from an automaton, in declaration order. */
function descendants(analysis, name) {
    return analysis.resolution.globals.filter((g) => g.kind === 'automaton' && g.node !== null && g.node.parent === name)
        .map((g) => itemOf(analysis.tokens, g));
}

/**
 * Lists the declarations that instantiate a template.
 *
 * @param {object} analysis an analysis result
 * @param {string} name the template name
 * @returns {Array<{item: object, sites: Array<object>}>} per declaration, its item and the spans of the template name at each instantiation
 */
function callers(analysis, name) {
    const target = analysis.resolution.globals.find((g) => g.name === name && g.kind === 'template');
    const out = [];
    for (const g of target === undefined ? [] : analysis.resolution.globals) {
        if (g.node === null || g.nameAt < 0 || !CALLING.has(g.kind)) {
            continue;
        }
        const sites = instantiations(analysis, g).filter((found) => found.template === target).map((found) => analysis.tokens.span(found.at));
        if (sites.length > 0) {
            out.push({ item: itemOf(analysis.tokens, g), sites });
        }
    }
    return out;
}

/**
 * Lists the templates of the unit a declaration instantiates.
 *
 * @param {object} analysis an analysis result
 * @param {string} name the name of the declaration
 * @returns {Array<{item: object, sites: Array<object>}>} per template, its item and the spans of its name at each instantiation
 */
function callees(analysis, name) {
    const own = declared(analysis, name);
    const byTemplate = new Map();
    for (const found of own === null || !CALLING.has(own.kind) ? [] : instantiations(analysis, own)) {
        // A template of an imported source has no declaration here to lead to.
        if (found.template.node !== null && found.template.nameAt >= 0) {
            byTemplate.set(found.template, [...(byTemplate.get(found.template) ?? []), analysis.tokens.span(found.at)]);
        }
    }
    return [...byTemplate].map(([template, sites]) => ({ item: itemOf(analysis.tokens, template), sites }));
}

module.exports = { itemAt, parents, descendants, callers, callees };