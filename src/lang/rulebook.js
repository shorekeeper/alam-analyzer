'use strict';

/**
 * The rule registry of the plugin as the analyzer sees it: a reader of the rule file and the check of rule citations against it.
 *
 * The reader understands the subset of YAML the rule file is written in: a top-level 'rules' mapping whose keys are rule identifiers, each mapped to a description, to a flow mapping with 'text' and 'limitation', or to a nested block with those two keys. Anything else is skipped. A rule without a description is not a rule.
 *
 * Codes: R001 citation of a rule the registry does not hold, in a literal reachable from the bodies of the rules of a verified unit, which is where the server looks for it; A004 such a citation in any other literal. A004 belongs to the analyzer alone and is a warning: the server loads the unit, and the citation fails when it is used.
 *
 * The module does not depend on the editor API.
 */

const duration = require('./duration');
const { children } = require('./locate');

const ENTRY = /^\s+(?:"(P(?:\.[0-9]+)+)"|'(P(?:\.[0-9]+)+)'|(P(?:\.[0-9]+)+))\s*:(?:\s+(.*))?$/;
const CHILD = /^\s+(text|limitation)\s*:(?:\s+(.*))?$/;
const QUOTED = '"(?:[^"\\\\]|\\\\.)*"|\'(?:[^\']|\'\')*\'';

/** Decodes a scalar: a quoted text without its quotes, or a plain text without a trailing comment. */
function scalar(raw) {
    const s = raw.trim();
    if (s.startsWith('"')) {
        const m = /^"((?:[^"\\]|\\.)*)"/.exec(s);
        return m === null ? '' : m[1].replace(/\\(.)/g, '$1');
    }
    if (s.startsWith("'")) {
        const m = /^'((?:[^']|'')*)'/.exec(s);
        return m === null ? '' : m[1].replace(/''/g, "'");
    }
    if (s.startsWith('#')) {
        return '';
    }
    const comment = s.search(/\s#/);
    return (comment < 0 ? s : s.slice(0, comment)).trim();
}

/** Extracts the value of one key of a flow mapping, or the empty text when the key is absent. */
function piece(flow, key) {
    const m = new RegExp('\\b' + key + '\\s*:\\s*(' + QUOTED + '|[^,}]*)').exec(flow);
    return m === null ? '' : scalar(m[1]);
}

/**
 * Reads a rule file.
 *
 * @param {string} text the content of the file
 * @returns {Map<string, {id: string, text: string, limitation: (string|null), line: number}>} the rules by identifier, in file order; 'line' is the one-based line of the entry
 */
function read(text) {
    const rules = new Map();
    const lines = text.split(/\r?\n/);
    let inside = false;
    let open = null;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const body = line.trim();
        if (body === '' || body.startsWith('#')) {
            continue;
        }
        if (!/^\s/.test(line)) {
            inside = /^rules\s*:\s*(#.*)?$/.test(body);
            open = null;
            continue;
        }
        if (!inside) {
            continue;
        }
        const entry = ENTRY.exec(line);
        if (entry !== null) {
            const value = (entry[4] ?? '').trim();
            open = { id: entry[1] ?? entry[2] ?? entry[3], text: '', limitation: null, line: i + 1 };
            if (value.startsWith('{')) {
                open.text = piece(value, 'text');
                open.limitation = piece(value, 'limitation') || null;
            } else {
                open.text = scalar(value);
            }
            rules.set(open.id, open);
            continue;
        }
        const child = CHILD.exec(line);
        if (child === null || open === null) {
            open = null;
        } else if (child[1] === 'text') {
            open.text = scalar(child[2] ?? '');
        } else {
            open.limitation = scalar(child[2] ?? '') || null;
        }
    }
    for (const [id, rule] of rules) {
        if (rule.text === '') {
            rules.delete(id);
        } else {
            Object.freeze(rule);
        }
    }
    return rules;
}

/**
 * Checks the rule citations of a unit against a registry.
 *
 * @param {import('./tokens').TokenBuffer} tokens the token buffer
 * @param {Array<object>} declarations the declaration nodes of the unit
 * @param {Map<string, object>|null} rules the registry, or null when it is not known and nothing is checked
 * @param {Set<object>|null} reached the rule-identifier literals verification reached from the bodies of the rules, or null when the unit was not verified
 * @param {import('./diagnostics').Diagnostics} diagnostics the sink receiving the diagnostics
 * @returns {void}
 */
function cite(tokens, declarations, rules, reached, diagnostics) {
    if (rules === null) {
        return;
    }
    const unknown = [];
    const work = [...declarations];
    while (work.length > 0) {
        const node = work.pop();
        if (node.kind === 'RuleLit' && !rules.has(node.id)) {
            unknown.push(node);
        }
        for (const child of children(node)) {
            work.push(child.node);
        }
    }
    for (const node of unknown.sort((a, b) => a.at - b.at)) {
        if (reached !== null && reached.has(node)) {
            diagnostics.error('R001', tokens.span(node.at), "cites unknown rule '" + node.id + "'");
        } else {
            diagnostics.warning('A004', tokens.span(node.at), "cites unknown rule '" + node.id
                + "'; the server verifies only the literals reachable from the rules of a unit without errors");
        }
    }
}

const PERIOD = /^(?:[0-9]+[smhdw])+$/;

/**
 * Returns the limitation period of a rule: the longest window an automaton citing the rule may accrue events over.
 *
 * @param {Map<string, object>|null} rules the registry, or null when it is not known
 * @param {string|null} id the rule identifier
 * @returns {bigint} the period in milliseconds; zero when the registry is not known, the rule is not held, or it declares no period
 */
function limitation(rules, id) {
    const rule = rules === null ? undefined : rules.get(id);
    const period = rule === undefined || rule.limitation === null ? '' : rule.limitation.toLowerCase();
    return PERIOD.test(period) ? duration.millis(period) : 0n;
}

module.exports = { read, cite, limitation };