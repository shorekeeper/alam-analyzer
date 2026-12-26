'use strict';

/**
 * The annotation catalogue of the plugin, mirrored: the names in catalogue order, where each may appear, the parameters each admits, the name each constructor of the Annotation sum materialises to, the permission node of an annotation, and the surface grammar of an annotation token.
 *
 * A token is '[!]@name[(item, ...)]'. An item is 'key=value' when the text before its first equals sign outside quotes is an identifier, and a positional value otherwise. Commas and equals signs inside double quotes are literal, and the double quotes around a value are removed.
 *
 * The module does not depend on the editor API.
 */

const { TEMPORAL } = require('./measures');

const PERMANENT_WORDS = Object.freeze(['permanent', 'perm', 'perma', 'forever']);
const SPAN = /^(?:[0-9]+[smhdw])+$/;
const INTEGER = /^[+-]?[0-9]+$/;
const INT32_MAX = 2147483647n;

const NAME_CHAR = /^[\p{L}\p{Nd}_-]$/u;
const IDENTIFIER = /^[\p{L}_][\p{L}\p{Nd}_-]*$/u;

// ----------------------------------------------------------------------
// Parameter schemas
// ----------------------------------------------------------------------

/** Reports whether a token carries exactly one positional parameter and no named one. */
function single(token) {
    return token.named.size === 0 && token.positional.length === 1;
}

const FLAG = (token) => token.named.size === 0 && token.positional.length === 0;
const SINGLE = single;
const SEVERAL = (token) => token.named.size === 0 && token.positional.length >= 1;

const DURATION = (token) => {
    if (!single(token)) {
        return false;
    }
    const text = strip(token.positional[0]).toLowerCase();
    return PERMANENT_WORDS.includes(text) || SPAN.test(text);
};

const POSITIVE = (token) => {
    if (!single(token) || !INTEGER.test(token.positional[0])) {
        return false;
    }
    const value = BigInt(token.positional[0]);
    return value > 0n && value <= INT32_MAX;
};

const MEASURE = (token) => single(token) && Object.hasOwn(TEMPORAL, strip(token.positional[0]).toUpperCase());

const TOGGLE = (token) => single(token) && (token.positional[0] === 'on' || token.positional[0] === 'off');

/** The evidence schema: no parameter, the one word 'required', or the named form with 'url' and optionally 'type'. */
const EVIDENCE = (token) => {
    if (token.named.size === 0) {
        return token.positional.length === 0 || (token.positional.length === 1 && token.positional[0] === 'required');
    }
    return token.positional.length === 0 && token.named.has('url') && [...token.named.keys()].every((key) => key === 'url' || key === 'type');
};

/** Catalogue entries in catalogue order: the name, whether the annotation is admitted in layout configuration, and the test of its parameters. The rest are inline-only. */
const CATALOGUE = Object.freeze([
    ['shadow', true, FLAG], ['silent', true, FLAG], ['evidence', true, EVIDENCE], ['notify', true, SEVERAL], ['warn-first', true, POSITIVE],
    ['escalate', true, FLAG], ['appeal', true, TOGGLE], ['decay', true, DURATION], ['ghost', true, FLAG], ['rubberband', true, FLAG],
    ['now', false, FLAG], ['dry-run', false, FLAG], ['as', false, SINGLE], ['backdate', false, DURATION], ['link', false, SINGLE],
    ['reason', false, SINGLE], ['stay', false, DURATION], ['tariff', true, DURATION], ['waive', false, SINGLE], ['measure', false, MEASURE],
    ['commute', false, MEASURE], ['count', false, SINGLE], ['remand', false, FLAG], ['amend', false, POSITIVE], ['weave', false, SINGLE],
    ['probation', true, DURATION], ['transcript', true, FLAG], ['note', false, SINGLE], ['depart', false, SINGLE],
    ['consecutive', true, FLAG], ['expunge', true, DURATION], ['review', true, DURATION], ['suspended', true, DURATION],
]);

/** Annotation names in catalogue order; the order decides which pair a relationship check names first. */
const ORDER = Object.freeze(CATALOGUE.map((entry) => entry[0]));

const SCOPE = new Map(CATALOGUE.map((entry) => [entry[0], entry[1]]));
const SCHEMA = new Map(CATALOGUE.map((entry) => [entry[0], entry[2]]));

/** Annotation name of each constructor of the Annotation sum. 'Reason' is absent: it materialises to an override, not to an annotation. */
const CTOR_NAMES = Object.freeze({
    Notify: 'notify', Evidence: 'evidence', Escalate: 'escalate', Silent: 'silent', Shadow: 'shadow', Ghost: 'ghost',
    Rubberband: 'rubberband', Transcript: 'transcript', Link: 'link', Depart: 'depart', WarnFirst: 'warn-first', Decay: 'decay',
    Stay: 'stay', Tariff: 'tariff', Probation: 'probation',
});

/** Reports whether a name is in the catalogue. */
function known(name) {
    return SCOPE.has(name);
}

/** Reports whether an annotation is admitted in layout configuration. */
function configScoped(name) {
    return SCOPE.get(name) === true;
}

/** Returns the permission node an issuer must hold to apply an annotation. */
function permission(name) {
    return 'minutiae.annotation.' + name;
}

/**
 * Reports whether the parameters of a token satisfy the catalogue entry of its annotation.
 *
 * @param {{name: string, positional: Array<string>, named: Map<string, string>}} token a parsed token
 * @returns {boolean} true when the annotation is in the catalogue and admits the parameters
 */
function accepts(token) {
    const schema = SCHEMA.get(token.name);
    return schema !== undefined && schema(token);
}

// ----------------------------------------------------------------------
// Token grammar
// ----------------------------------------------------------------------

/** Removes the leading and trailing characters up to the space character, which is what the plugin trims. */
function strip(text) {
    return text.replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, '');
}

/** Reports whether the character at an index is a double quote that opens or closes a quoted value. */
function quoteAt(s, i) {
    return s[i] === '"' && (i === 0 || s[i - 1] !== '\\');
}

function splitOutsideQuotes(s) {
    const parts = [];
    let quoted = false;
    let start = 0;
    for (let i = 0; i < s.length; i++) {
        if (quoteAt(s, i)) {
            quoted = !quoted;
        } else if (s[i] === ',' && !quoted) {
            parts.push(s.slice(start, i));
            start = i + 1;
        }
    }
    parts.push(s.slice(start));
    return parts;
}

function equalsOutsideQuotes(s) {
    let quoted = false;
    for (let i = 0; i < s.length; i++) {
        if (quoteAt(s, i)) {
            quoted = !quoted;
        } else if (s[i] === '=' && !quoted) {
            return i;
        }
    }
    return -1;
}

function unquote(s) {
    if (s.length >= 2 && s[0] === '"' && s[s.length - 1] === '"') {
        return s.slice(1, -1).replaceAll('\\"', '"').replaceAll('\\\\', '\\');
    }
    return s;
}

/**
 * Parses an annotation token.
 *
 * @param {string} text the token, such as '@warn-first(2)'
 * @returns {{negated: boolean, name: string, positional: Array<string>, named: Map<string, string>}|null} the negation marker, the name, the positional parameters in order, and the named ones; null when the text violates the token grammar
 */
function parseToken(text) {
    const s = strip(text);
    let i = 0;
    const negated = s[0] === '!';
    if (negated) {
        i++;
    }
    if (s[i] !== '@') {
        return null;
    }
    i++;
    const nameStart = i;
    while (i < s.length && NAME_CHAR.test(s[i])) {
        i++;
    }
    if (i === nameStart) {
        return null;
    }
    const token = { negated, name: s.slice(nameStart, i), positional: [], named: new Map() };
    if (i === s.length) {
        return token;
    }
    // The parameter list runs to the last parenthesis of the token, and nothing may follow it.
    if (s[i] !== '(' || s.lastIndexOf(')') !== s.length - 1) {
        return null;
    }
    const inner = strip(s.slice(i + 1, s.length - 1));
    if (inner === '') {
        return token;
    }
    for (const part of splitOutsideQuotes(inner)) {
        const item = strip(part);
        if (item === '') {
            return null;
        }
        const eq = equalsOutsideQuotes(item);
        if (eq > 0 && IDENTIFIER.test(item.slice(0, eq))) {
            const key = item.slice(0, eq);
            if (token.named.has(key)) {
                return null;
            }
            token.named.set(key, unquote(strip(item.slice(eq + 1))));
        } else {
            token.positional.push(unquote(item));
        }
    }
    return token;
}

module.exports = { ORDER, CTOR_NAMES, known, configScoped, permission, accepts, parseToken };