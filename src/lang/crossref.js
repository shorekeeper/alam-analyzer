'use strict';

/**
 * References and rename across the units of one definitions directory.
 *
 * A declaration a unit exports is one thing in every unit that sees it: the unit that declares it holds its symbol, and every unit that imports that source holds a symbol standing for it. The two are tied by an identity: the file of the declaring unit and a key, the name of a declaration or 'Schema.field' for a field of a schema. Constants, schemas, matrices, transforms, templates, rules, and the fields of schemas have an identity; automata and local names are seen by one unit only and have none, and neither has a parameter of a template.
 *
 * The units are analysed together under a loader that serves their own texts, so every unit sees the others as they stand, saved or not. A rename is admitted only when it changes nothing but the spelling: the renamed texts are analysed again, and every unit that declares or imports the declaration must hold the same occurrences and report the same diagnostic codes. It refuses with 'incomplete' when faults of such a unit can hide occurrences, with 'conflict' when the rename would change meaning, and with 'invalid-name' for a name that is no identifier.
 *
 * The module does not depend on the editor API.
 */

const { analyze } = require('./analyze');
const { symbolAt } = require('./navigate');
const renaming = require('./rename');

/** Kinds of the declarations a unit exports to the units that import it. */
const SHARED_KINDS = new Set(['constant', 'schema', 'matrix', 'transform', 'template', 'rule']);

/**
 * Returns the identity of what a symbol denotes across units.
 *
 * @param {object} symbol a symbol of a resolution
 * @param {string} file the file of the unit the symbol belongs to
 * @returns {{file: string, key: string}|null} the file of the declaring unit and the key of the declaration in it, or null for a symbol one unit alone sees
 */
function identityOf(symbol, file) {
    const key = symbol.kind === 'field' ? symbol.owner + '.' + symbol.name : SHARED_KINDS.has(symbol.kind) ? symbol.name : null;
    if (key === null) {
        return null;
    }
    if (symbol.origin) {
        return { file: symbol.origin.file, key };
    }
    // Without a token and without an origin the symbol is built in.
    return symbol.nameAt >= 0 ? { file, key } : null;
}

/**
 * Prepares the analysis of the sources of a definitions directory, each of which sees the others as they stand.
 *
 * @param {Array<{file: string, origin: string, text: string}>} sources the file, the path relative to the definitions directory with forward slashes, and the text of every unit
 * @param {boolean} [fold] whether import paths name files without regard to case, as they do on a file system that ignores it
 * @returns {function(object): {file: string, origin: string, text: string, analysis: object}} analyses one of the sources into its unit
 */
function analyzer(sources, fold = false) {
    const normal = (path) => {
        const slashed = path.replace(/\\/g, '/');
        return fold ? slashed.toLowerCase() : slashed;
    };
    const byOrigin = new Map(sources.map((source) => [normal(source.origin), source]));
    const load = (path) => {
        const source = byOrigin.get(normal(path));
        return source === undefined ? null : { text: source.text, file: source.file };
    };
    return (source) => ({
        file: source.file, origin: source.origin, text: source.text, analysis: analyze(source.text, { origin: source.origin, load }),
    });
}

/**
 * Analyses every source of a definitions directory.
 *
 * @param {Array<{file: string, origin: string, text: string}>} sources the sources, as {@link analyzer} takes them
 * @param {boolean} [fold] as given to {@link analyzer}
 * @returns {Array<{file: string, origin: string, text: string, analysis: object}>} the units, one per source, in their order
 */
function analyzeAll(sources, fold = false) {
    return sources.map(analyzer(sources, fold));
}

/** Returns the ascending token indices of the occurrences of an identity in a unit. */
function occurrencesIn(unit, identity) {
    const { tokens, resolution } = unit.analysis;
    const verdicts = new Map();
    const out = [];
    for (let i = 0; i < tokens.size; i++) {
        const symbol = resolution.symbolAt(i);
        if (symbol === null) {
            continue;
        }
        let hit = verdicts.get(symbol);
        if (hit === undefined) {
            const own = identityOf(symbol, unit.file);
            hit = own !== null && own.file === identity.file && own.key === identity.key;
            verdicts.set(symbol, hit);
        }
        if (hit) {
            out.push(i);
        }
    }
    return out;
}

/** Finds the unit of a file and what the position in it denotes; null when the position has no identity across units. */
function targetAt(units, file, line, column) {
    const unit = units.find((candidate) => candidate.file === file);
    const hit = unit === undefined ? null : symbolAt(unit.analysis, line, column);
    const identity = hit === null ? null : identityOf(hit.symbol, file);
    return identity === null ? null : { symbol: hit.symbol, identity };
}

/**
 * Returns the name at a position when it denotes something other units may see.
 *
 * @param {object} analysis an analysis result of one unit
 * @param {number} line one-based line
 * @param {number} column one-based column
 * @returns {string|null} the name, or null when the position names nothing or names what one unit alone sees
 */
function sharedName(analysis, line, column) {
    const hit = symbolAt(analysis, line, column);
    return hit !== null && identityOf(hit.symbol, '') !== null ? hit.symbol.name : null;
}

/**
 * Decides whether the name at a position can be renamed, across units or within its own.
 *
 * @param {object} analysis an analysis result of one unit
 * @param {number} line one-based line
 * @param {number} column one-based column
 * @returns {{ok: true, span: object, name: string}|{ok: false, reason: string, name: string}} the span of the occurrence and the current name, or a refusal
 */
function prepare(analysis, line, column) {
    const hit = symbolAt(analysis, line, column);
    if (hit !== null && identityOf(hit.symbol, '') !== null) {
        return { ok: true, span: analysis.tokens.span(hit.index), name: hit.symbol.name };
    }
    return renaming.prepare(analysis, line, column);
}

/**
 * Lists the occurrences of what a position denotes, in every unit.
 *
 * @param {Array<object>} units the units, as {@link analyzeAll} returns them
 * @param {string} file the file of the unit the position lies in
 * @param {number} line one-based line
 * @param {number} column one-based column
 * @param {boolean} includeDeclaration whether the defining occurrence is listed
 * @returns {Array<{file: string, span: object}>|null} the occurrences in the order of the units and of the source, or null when the position has no identity across units
 */
function references(units, file, line, column, includeDeclaration) {
    const target = targetAt(units, file, line, column);
    if (target === null) {
        return null;
    }
    const out = [];
    for (const unit of units) {
        const { tokens, resolution } = unit.analysis;
        for (const at of occurrencesIn(unit, target.identity)) {
            const declaration = unit.file === target.identity.file && resolution.symbolAt(at).nameAt === at;
            if (includeDeclaration || !declaration) {
                out.push({ file: unit.file, span: tokens.span(at) });
            }
        }
    }
    return out;
}

function refuse(reason, name) {
    return { ok: false, reason, name };
}

/** Reports whether a unit declares or imports the source of a file, and so may hold occurrences of its declarations. */
function concerns(unit, file) {
    return unit.file === file || unit.analysis.imports.some((link) => link.units.some((record) => record.file === file));
}

/**
 * Computes the edits that rename what a position denotes, in every unit.
 *
 * @param {Array<object>} units the units, as {@link analyzeAll} returns them
 * @param {string} file the file of the unit the position lies in
 * @param {number} line one-based line
 * @param {number} column one-based column
 * @param {string} newName the new name
 * @param {boolean} [fold] as given to {@link analyzeAll}
 * @returns {{ok: true, edits: Array<{file: string, span: object, text: string}>}|{ok: false, reason: string, name: string}|null} one edit per occurrence, a refusal, or null when the position has no identity across units
 */
function rename(units, file, line, column, newName, fold = false) {
    const target = targetAt(units, file, line, column);
    if (target === null) {
        return null;
    }
    const { symbol, identity } = target;
    if (!renaming.validName(newName)) {
        return refuse('invalid-name', newName);
    }
    if (newName === symbol.name) {
        return { ok: true, edits: [] };
    }
    // Without the declaring unit at hand its declaration would keep the old name.
    if (!units.some((unit) => unit.file === identity.file)) {
        return refuse('incomplete', symbol.name);
    }
    const concerned = units.filter((unit) => concerns(unit, identity.file));
    if (concerned.some((unit) => renaming.obscured(unit.analysis, symbol))) {
        return refuse('incomplete', symbol.name);
    }

    const found = new Map(concerned.map((unit) => [unit, occurrencesIn(unit, identity)]));
    const texts = new Map();
    for (const [unit, ats] of found) {
        const { tokens } = unit.analysis;
        let text = unit.text;
        for (let i = ats.length - 1; i >= 0; i--) {
            text = text.slice(0, tokens.start(ats[i])) + newName + text.slice(tokens.end(ats[i]));
        }
        texts.set(unit.file, text);
    }
    const after = analyzeAll(units.map((unit) => ({ file: unit.file, origin: unit.origin, text: texts.get(unit.file) ?? unit.text })), fold);
    const renamed = { file: identity.file, key: symbol.kind === 'field' ? symbol.owner + '.' + newName : newName };
    const codes = (analysis) => analysis.diagnostics.map((d) => d.code).join(' ');
    for (const unit of concerned) {
        const twin = after.find((candidate) => candidate.file === unit.file);
        const before = found.get(unit);
        // An identifier replaces an identifier, so token indices carry over; a changed token count means the new name fused with its surroundings.
        const held = twin.analysis.tokens.size === unit.analysis.tokens.size ? occurrencesIn(twin, renamed) : null;
        if (held === null || held.length !== before.length || held.some((at, i) => at !== before[i])
            || codes(twin.analysis) !== codes(unit.analysis)) {
            return refuse('conflict', newName);
        }
    }
    const edits = [];
    for (const [unit, ats] of found) {
        for (const at of ats) {
            edits.push({ file: unit.file, span: unit.analysis.tokens.span(at), text: newName });
        }
    }
    return { ok: true, edits };
}

module.exports = { identityOf, analyzer, analyzeAll, sharedName, prepare, references, rename };