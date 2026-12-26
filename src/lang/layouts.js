'use strict';

/**
 * Layouts as the plugin compiles them: definitions read from the layout file, definitions stamped by expansions, and the set of invocable layouts the two yield.
 *
 * A definition carries a key, whether the key is private, the key of its parent or null, and its own rule, measure, duration, ladder, and annotation names, null where it inherits. A duration term is an object with 'permanent' and BigInt 'millis'. A definition of the file that the plugin skips as malformed is skipped here; that includes a definition with an annotation token that violates the token grammar, or whose parameters the catalogue entry of the annotation rejects. The compiler also takes null in place of a definition, which marks the key, and every key that inherits from it, as unknown.
 *
 * Compilation mirrors the plugin: the file prevails over stamped definitions, the first stamped definition of a key over later ones; inheritance is flattened, a cycle or a missing parent removes the layout; a layout whose rule the registry does not hold, a private layout, and a layout without a rule, without a measure, or with a measure that does not fit its duration is not invocable.
 *
 * The module does not depend on the editor API.
 */

const { CTOR_NAMES, accepts, configScoped, parseToken } = require('./annotations');
const duration = require('./duration');
const { TEMPORAL } = require('./measures');

const PERMANENT = Object.freeze({ permanent: true, millis: 0n });
const PERMANENT_WORDS = Object.freeze(['permanent', 'perm', 'perma', 'forever']);
const SPAN = /^(?:[0-9]+[smhdw])+$/;

function finite(millis) {
    return Object.freeze({ permanent: false, millis });
}

/** Reads a duration term the way the plugin parses one; undefined for a text the plugin rejects. */
function parseTerm(raw) {
    if (typeof raw !== 'string') {
        return undefined;
    }
    const text = raw.trim().toLowerCase();
    if (PERMANENT_WORDS.includes(text)) {
        return PERMANENT;
    }
    return SPAN.test(text) ? finite(duration.millis(text)) : undefined;
}

/** Reads one definition of the file: the definition, or undefined when the plugin skips it. */
function readDefinition(key, body) {
    if (!(body instanceof Map)) {
        return undefined;
    }
    const text = (name) => {
        const value = body.get(name);
        return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
    };
    let term = null;
    if (body.get('duration') !== undefined && body.get('duration') !== null) {
        term = parseTerm(body.get('duration'));
        if (term === undefined) {
            return undefined;
        }
    }
    let escalation = null;
    if (Array.isArray(body.get('escalation'))) {
        escalation = body.get('escalation').map(parseTerm);
        if (escalation.includes(undefined)) {
            return undefined;
        }
    }
    const annotations = [];
    for (const token of Array.isArray(body.get('annotations')) ? body.get('annotations') : []) {
        // The plugin reads the list as texts and passes over an entry that is none.
        if (typeof token !== 'string') {
            continue;
        }
        const parsed = parseToken(token);
        // A malformed token, a negation, an inline-only annotation, and parameters outside the schema each make the plugin skip the definition.
        if (parsed === null || parsed.negated || !configScoped(parsed.name) || !accepts(parsed)) {
            return undefined;
        }
        annotations.push(parsed.name);
    }
    let measure = text('measure');
    if (measure !== null) {
        measure = measure.toUpperCase();
        if (!Object.hasOwn(TEMPORAL, measure)) {
            return undefined;
        }
    }
    return { key, isPrivate: key.startsWith('_'), extendsKey: text('extends'), rule: text('rule'), measure, duration: term, escalation, annotations };
}

/**
 * Reads the definitions of a parsed layout file.
 *
 * @param {*} root the file as {@link module:lang/yaml} reads it
 * @returns {Map<string, (object|null)>} the definitions by key
 */
function readFile(root) {
    const out = new Map();
    const section = root instanceof Map ? root.get('layouts') : null;
    if (!(section instanceof Map)) {
        return out;
    }
    for (const [key, body] of section) {
        const definition = readDefinition(key, body);
        if (definition !== undefined) {
            out.set(key, definition);
        }
    }
    return out;
}

/**
 * Lowers the layout records an evaluation stamped into definitions.
 *
 * @param {Array<{value: object}>} stamped the layout records of an evaluation
 * @returns {Array<object>} one definition per record, in production order
 */
function stamp(stamped) {
    return stamped.map(({ value }) => {
        const [key, rule, , measure, term, escalation, annotations] = value.fields;
        return {
            key: key.value,
            isPrivate: false,
            extendsKey: null,
            rule: rule.id,
            measure: measure.ctor,
            // Only a fixed term lowers to a declared duration; the permanent term lowers to its absence.
            duration: term.ctor === 'Fixed' ? finite(term.fields[0].millis) : null,
            escalation: escalation.ctor === 'Steps'
                ? escalation.fields[0].items.map((rung) => (rung.ctor === 'Permanent' ? PERMANENT : finite(rung.fields[0].millis)))
                : null,
            annotations: annotations.items.map((a) => CTOR_NAMES[a.ctor] ?? a.ctor.toLowerCase()),
        };
    });
}

function merge(definition, parent) {
    return {
        key: definition.key,
        isPrivate: definition.isPrivate,
        rule: definition.rule ?? parent?.rule ?? null,
        measure: definition.measure ?? parent?.measure ?? null,
        duration: definition.duration ?? parent?.duration ?? null,
        escalation: definition.escalation ?? parent?.escalation ?? [],
        annotations: [...(parent?.annotations ?? []), ...definition.annotations],
    };
}

/**
 * Compiles definitions into the invocable layouts.
 *
 * @param {Map<string, (object|null)>} fileDefinitions the definitions of the layout file
 * @param {Array<object>} stamped the stamped definitions, in precedence order
 * @param {Map<string, object>|null} rules the rule registry, or null when it is not known and no layout is removed for its rule
 * @returns {Map<string, (object|null)>} the invocable layouts by key, each with its effective rule, measure, duration or null, ladder, and annotation names; null for a key whose layout cannot be judged
 */
function compile(fileDefinitions, stamped, rules) {
    const definitions = new Map(fileDefinitions);
    for (const definition of stamped) {
        if (!definitions.has(definition.key)) {
            definitions.set(definition.key, definition);
        }
    }
    // Outcome per key: a layout, null for one that cannot be judged, false for one that fails to resolve. Chains are followed without recursion.
    const resolved = new Map();
    for (const start of definitions.keys()) {
        const chain = [];
        let key = start;
        let base;
        for (;;) {
            if (resolved.has(key)) {
                base = resolved.get(key);
                break;
            }
            if (!definitions.has(key) || chain.includes(key)) {
                base = false;
                break;
            }
            const definition = definitions.get(key);
            if (definition === null) {
                resolved.set(key, null);
                base = null;
                break;
            }
            chain.push(key);
            if (definition.extendsKey === null) {
                base = undefined;
                break;
            }
            key = definition.extendsKey;
        }
        for (let i = chain.length - 1; i >= 0; i--) {
            base = base === false || base === null ? base : merge(definitions.get(chain[i]), base);
            resolved.set(chain[i], base);
        }
    }
    const view = new Map();
    for (const [key, layout] of resolved) {
        if (layout === false) {
            continue;
        }
        if (layout === null) {
            view.set(key, null);
            continue;
        }
        if (layout.rule !== null && rules !== null && !rules.has(layout.rule)) {
            continue;
        }
        if (layout.isPrivate || layout.rule === null || layout.measure === null) {
            continue;
        }
        const kind = TEMPORAL[layout.measure];
        if ((kind === 'INSTANTANEOUS' && layout.duration !== null) || (kind === 'TEMPORAL' && layout.duration === null)) {
            continue;
        }
        view.set(key, layout);
    }
    return view;
}

/**
 * Reports whether an explicit finite span lies outside the guideline of a layout: its declared duration together with the rungs of its ladder. A layout that declares neither sets no guideline.
 *
 * @param {object} layout a compiled layout
 * @param {bigint} millis the span in milliseconds
 * @returns {boolean} true when the layout sets a guideline and the span is not part of it
 */
function departs(layout, millis) {
    if (layout.duration === null && layout.escalation.length === 0) {
        return false;
    }
    const equals = (term) => term !== null && !term.permanent && term.millis === millis;
    return !equals(layout.duration) && !layout.escalation.some(equals);
}

/**
 * Finds the line of every layout key of a layout file.
 *
 * @param {string} text the content of the file
 * @returns {Map<string, number>} the one-based line of each key that stands directly below the top-level 'layouts' mapping, the first line for a key written twice
 */
function keyLines(text) {
    const out = new Map();
    let inside = false;
    let indent = -1;
    text.split(/\r?\n/).forEach((raw, i) => {
        const body = raw.trim();
        if (body === '' || body.startsWith('#')) {
            return;
        }
        const lead = raw.length - raw.trimStart().length;
        if (lead === 0) {
            inside = /^layouts\s*:/.test(body);
            indent = -1;
            return;
        }
        if (!inside) {
            return;
        }
        // The first line below the section sets the indentation of the keys; deeper lines belong to a definition.
        if (indent < 0) {
            indent = lead;
        }
        const entry = lead === indent ? /^(?:"([^"]*)"|'([^']*)'|([^\s:#][^:]*?))\s*:/.exec(body) : null;
        if (entry !== null) {
            const key = entry[1] ?? entry[2] ?? entry[3];
            if (!out.has(key)) {
                out.set(key, i + 1);
            }
        }
    });
    return out;
}

module.exports = { readFile, stamp, compile, departs, keyLines };