'use strict';

/**
 * Comparison of the diagnostics of the server compiler with those of the analyzer for one unit.
 *
 * The two agree by design on codes and on the start of positions, not on wording. A server diagnostic with a position, in a unit without imports, is matched by code, line, and column; one without a position, or in a unit with imports, whose spliced declarations keep the positions of their own files, is matched by code alone. A server diagnostic without a match is a divergence. The reverse is a divergence only when the server accepts the unit: the server stops a declaration at its first fault where the analyzer checks its parts independently, so beside a server error further analyzer errors are expected. Codes of the analyzer alone and findings against layouts, which the server run does not make, are not compared.
 *
 * The module does not depend on the editor API.
 */

const { Severity } = require('./diagnostics');

/** A message the server prefixed with the path of an imported source. */
const IMPORTED = /^[^\s:]+\.alam: /;

/** Codes only the binding against layouts reports. */
const BINDING = new Set(['R012', 'R013']);

/**
 * Reads the report the server compiler printed.
 *
 * @param {string} text the standard output of the run
 * @returns {Map<string, {read: boolean, ok: boolean, diagnostics: Array<object>}>|null} the units by origin, or null when the text holds no well-formed report
 */
function parseReport(text) {
    const start = text.indexOf('{"units"');
    let root;
    try {
        root = JSON.parse(start < 0 ? text : text.slice(start));
    } catch {
        return null;
    }
    if (root === null || typeof root !== 'object' || !Array.isArray(root.units)) {
        return null;
    }
    const out = new Map();
    for (const unit of root.units) {
        if (unit === null || typeof unit !== 'object' || typeof unit.origin !== 'string' || !Array.isArray(unit.diagnostics)) {
            return null;
        }
        const diagnostics = unit.diagnostics.filter((d) => d !== null && typeof d === 'object' && typeof d.code === 'string'
            && typeof d.message === 'string' && Number.isInteger(d.line) && Number.isInteger(d.column));
        out.set(unit.origin, { read: unit.read !== false, ok: unit.ok === true, diagnostics });
    }
    return out;
}

/**
 * Compares the diagnostics of one unit.
 *
 * @param {{ok: boolean, diagnostics: Array<object>}} server the unit of the server report
 * @param {{diagnostics: ReadonlyArray<object>, imports: Array<object>}} analysis the analysis of the same text, made without layouts
 * @returns {Array<{side: string, code: string, line: number, column: number, message: string}>} the divergences; 'side' is 'server' for a diagnostic the analyzer lacks and 'analyzer' for an error the server does not report; a position that is not known is zero
 */
function compare(server, analysis) {
    const own = analysis.diagnostics;
    const flat = analysis.imports.length === 0;
    const taken = new Set();
    const take = (accepts) => {
        const index = own.findIndex((d, k) => !taken.has(k) && accepts(d));
        if (index >= 0) {
            taken.add(index);
        }
        return index >= 0;
    };
    const out = [];
    // Exact positions are matched first, so a diagnostic without one cannot take the partner of one that has it.
    const loose = [];
    for (const d of server.diagnostics) {
        if (!flat || d.line <= 0) {
            loose.push(d);
        } else if (!take((o) => o.code === d.code && o.line === d.line && o.column === d.column)) {
            out.push({ side: 'server', code: d.code, line: d.line, column: d.column, message: d.message });
        }
    }
    // The analyzer reports the faults of an imported source in that source and marks the import instead.
    const marked = own.some((d) => d.code === 'A003');
    for (const d of loose) {
        if (marked && d.code !== 'W005' && IMPORTED.test(d.message)) {
            continue;
        }
        if (!take((o) => o.code === d.code)) {
            out.push({ side: 'server', code: d.code, line: flat ? d.line : 0, column: flat ? d.column : 0, message: d.message });
        }
    }
    if (server.ok) {
        own.forEach((d, k) => {
            if (!taken.has(k) && d.severity === Severity.ERROR && !d.code.startsWith('A') && !BINDING.has(d.code) && !d.message.includes("layout '::")) {
                out.push({ side: 'analyzer', code: d.code, line: d.line, column: d.column, message: d.message });
            }
        });
    }
    return out;
}

module.exports = { parseReport, compare };