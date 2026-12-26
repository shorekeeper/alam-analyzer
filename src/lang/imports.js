'use strict';

/**
 * Linking of the imports of a unit.
 *
 * An import makes the declarations of the imported source visible to the importing unit, together with the declarations of the sources that source imports. Each imported source is analysed as a unit of its own and summarised as a unit record: the path it was imported by, the file it was read from, its exported symbols, the names of its automata, the layout definitions it stamps and whether they are all known, and the number and the first of its errors. Automata are not exported: an automaton arms rules and belongs to the unit that declares it.
 *
 * A link record describes one import declaration: its node, a status, the file of the imported source, and the unit records it brings, the imported source last. The status is 'ok', 'missing' when the path names no source, 'inadmissible' when the path may not be imported, 'cycle' when the path is being linked further up the chain, and 'unlinked' when the context has no loader or the loader does not know the source yet.
 *
 * The loader of a context takes a path as written in the import and returns the text and the file of the source, null when there is no such source, and undefined when it cannot tell yet.
 *
 * The module does not depend on the editor API.
 */

const { signature, documentation } = require('./describe');
const { Severity, render } = require('./diagnostics');
const { stamp } = require('./layouts');

const NONE = Object.freeze([]);

function record(status, file, units) {
    return { status, file, units };
}

/**
 * Reports whether a path may be imported: a relative '.alam' path whose segments name neither the current nor the parent directory.
 *
 * @param {string} path the path as written in the import
 * @returns {boolean} true when the path is admissible
 */
function admissible(path) {
    if (path.trim() === '' || !path.endsWith('.alam')) {
        return false;
    }
    if (path.startsWith('/') || path.startsWith('\\') || path.includes(':')) {
        return false;
    }
    return path.split(/[/\\]/).every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

/** Summarises an analysed source as a unit record. */
function describeUnit(path, file, analysis) {
    const { tokens, declarations, resolution, diagnostics } = analysis;
    const symbols = [];
    for (const g of resolution.globals) {
        // A symbol with an origin stands for a declaration of another source and is exported by the record of that source.
        if (g.origin || g.kind === 'automaton') {
            continue;
        }
        symbols.push(Object.freeze({
            kind: g.kind,
            name: g.name,
            type: g.type ?? null,
            rowType: g.rowType ?? null,
            events: g.events ?? null,
            templateKind: g.templateKind ?? null,
            params: g.kind === 'template' ? g.params.map((p) => Object.freeze({ name: p.name, type: p.type })) : null,
            signature: signature(tokens, g),
            documentation: documentation(tokens, g.node),
            origin: Object.freeze({ path, file, span: tokens.span(g.nameAt) }),
        }));
    }
    const errors = diagnostics.filter((d) => d.severity === Severity.ERROR);
    return Object.freeze({
        path,
        file,
        symbols: Object.freeze(symbols),
        automata: Object.freeze(declarations.filter((d) => d.kind === 'Automaton').map((d) => d.name)),
        errors: errors.length,
        firstError: errors.length === 0 ? null : render(errors[0]),
        layouts: Object.freeze(analysis.evaluation === null ? [] : stamp(analysis.evaluation.layouts)),
        certain: errors.length === 0 && analysis.evaluation !== null && analysis.evaluation.layoutsKnown,
    });
}

function linkOne(path, context, state, analyzeUnit) {
    if (typeof context.load !== 'function') {
        return record('unlinked', null, NONE);
    }
    if (!admissible(path)) {
        return record('inadmissible', null, NONE);
    }
    if (state.active.includes(path)) {
        return record('cycle', null, NONE);
    }
    if (!state.loaded.has(path)) {
        const source = context.load(path);
        if (source === undefined) {
            return record('unlinked', null, NONE);
        }
        if (source === null) {
            state.loaded.set(path, null);
        } else {
            state.active.push(path);
            const analysis = analyzeUnit(source.text, { ...context, origin: path }, state);
            state.active.pop();
            const units = [];
            const seen = new Set();
            for (const inner of analysis.imports) {
                for (const unit of inner.units) {
                    if (!seen.has(unit.path)) {
                        seen.add(unit.path);
                        units.push(unit);
                    }
                }
            }
            if (!seen.has(path)) {
                units.push(describeUnit(path, source.file, analysis));
            }
            state.loaded.set(path, { file: source.file, units: Object.freeze(units) });
        }
    }
    const entry = state.loaded.get(path);
    return entry === null ? record('missing', null, NONE) : record('ok', entry.file, entry.units);
}

/**
 * Links the imports of a parsed unit.
 *
 * @param {Array<object>} declarations the declaration nodes of the unit
 * @param {object} context the analysis context; its 'load' reads imported sources
 * @param {{active: Array<string>, loaded: Map<string, object>}} state the paths being linked up the chain and the sources linked so far in this analysis
 * @param {function(string, object, object): object} analyzeUnit analyses an imported source under a context and this state
 * @returns {Array<{node: object, status: string, file: (string|null), units: ReadonlyArray<object>}>} one link record per import declaration, in source order
 */
function link(declarations, context, state, analyzeUnit) {
    const out = [];
    for (const d of declarations) {
        if (d.kind === 'Import') {
            out.push(Object.freeze({ node: d, ...linkOne(d.path, context, state, analyzeUnit) }));
        }
    }
    return out;
}

module.exports = { link, admissible };