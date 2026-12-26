'use strict';

/**
 * Constructions as editor features complete them: the fields a construction must supply, and the expression proposed for a field of a given type.
 *
 * Two proposals exist. A snippet default is a placeholder the author types over, so it may name what is merely likely to be in scope. A well-typed expression is inserted without review, so it is given only when it is known to check in its position: it names an account only through an event that is in scope, cites only the rule its caller vouches for, and is withheld where the type admits no such form.
 *
 * The module does not depend on the editor API.
 */

const builtins = require('./builtins');
const T = require('./types');

/** Literal proposed for each primitive type that has a literal form. */
const PRIM_LITERALS = Object.freeze({ Bool: 'true', Int: '0', Real: '0.0', Text: '""', Duration: '1h' });

/** What a snippet default names where a type has no literal: the subject of an event bound as 'e', and the first rule of the shipped registry. */
const SNIPPET_SCOPE = Object.freeze({ account: 'e.subject', rule: 'P.1.1' });

/** Deepest admitted nesting of generated records and lambdas; it bounds the output over schemas that nest. */
const MAX_DEPTH = 4;

/** Returns the path of the first nullary constructor of a sum, or null when every constructor takes fields. */
function nullaryOf(sum) {
    const nullary = sum.ctors.find((c) => c.fields.length === 0);
    return nullary === undefined ? null : sum.name + '::' + nullary.name;
}

/**
 * Returns the value a snippet proposes for a field: the empty list, the first nullary constructor of a sum, or the default of a primitive.
 *
 * @param {object} type the type of the field
 * @returns {string} the placeholder text; empty when the type has no default
 */
function defaultOf(type) {
    if (type.tag === 'list') {
        return '{}';
    }
    if (type.tag === 'sum') {
        return nullaryOf(type) ?? '';
    }
    if (type.tag !== 'prim') {
        return '';
    }
    return type.name === 'Account' ? SNIPPET_SCOPE.account : type.name === 'Rule' ? SNIPPET_SCOPE.rule : PRIM_LITERALS[type.name] ?? '';
}

/**
 * Returns an expression that checks against a type in a position described by a scope.
 *
 * @param {object} type the expected type
 * @param {{account: (string|null), rule: string}} scope an expression of type Account that is valid in the position, or null when there is none, and a rule identifier that is valid to cite
 * @param {number} [depth] nesting of the expression inside the one being generated
 * @returns {string|null} the expression, or null when none is known to check
 */
function expressionOf(type, scope, depth = 0) {
    switch (type.tag) {
        case 'prim':
            return type.name === 'Account' ? scope.account : type.name === 'Rule' ? scope.rule : PRIM_LITERALS[type.name] ?? null;
        case 'list':
            return '{}';
        case 'sum':
            return nullaryOf(type);
        case 'rec': {
            if (depth >= MAX_DEPTH) {
                return null;
            }
            const parts = type.fields.map((f) => expressionOf(f.type, scope, depth + 1));
            if (parts.includes(null)) {
                return null;
            }
            return type.fields.length === 0
                ? type.name + ' { }'
                : type.name + ' { ' + type.fields.map((f, i) => '.' + f.name + ' = ' + parts[i]).join(', ') + ' }';
        }
        case 'func': {
            if (depth >= MAX_DEPTH) {
                return null;
            }
            const names = type.params.map((unused, i) => (type.params.length === 1 ? 'e' : 'e' + (i + 1)));
            // The parameters may shadow the name the outer account is read through, so inside the lambda an account is taken from its own event parameter or not at all.
            const event = type.params.findIndex((p) => p.tag === 'event');
            const body = expressionOf(type.result, { ...scope, account: event < 0 ? null : names[event] + '.subject' }, depth + 1);
            return body === null ? null : '(' + names.join(', ') + ') -> ' + body;
        }
        default:
            return null;
    }
}

/**
 * Returns the fields a construction must supply.
 *
 * @param {object} analysis an analysis result
 * @param {object} lit a record-literal node
 * @returns {ReadonlyArray<object>|null} the fields in declaration order, or null when the target names nothing constructible
 */
function constructedFields(analysis, lit) {
    const { resolution, types } = analysis;
    const target = lit.target;
    if (target === null) {
        const expected = types.typeOf(lit);
        return expected !== null && expected.tag === 'rec' ? expected.fields : null;
    }
    if (target.kind === 'NameRef') {
        const symbol = resolution.symbolAt(target.at);
        return symbol === null ? null : symbol.kind === 'record' ? symbol.subject.fields : symbol.kind === 'schema' ? symbol.type.fields : null;
    }
    if (target.kind === 'PathRef' && target.segments.length === 2) {
        const symbol = resolution.symbolAt(target.segmentAts[1]);
        return symbol !== null && symbol.kind === 'constructor' ? symbol.subject.ctor.fields : null;
    }
    if (target.kind === 'Instantiate' && target.target.kind === 'NameRef') {
        const events = target.args.map((arg) => (arg.kind === 'NameRef' ? builtins.event(arg.name) : null));
        if (events.length === 0 || events.includes(null)) {
            return null;
        }
        const guard = T.field('guard', T.func(events, T.BOOL, T.Effect.QUERY));
        if (target.target.name === 'Step' && events.length === 1) {
            return [guard];
        }
        if (target.target.name === 'Rule') {
            return [T.field('trigger', builtins.TRIGGER), guard, T.field('verdict', T.func(events, builtins.SANCTION, T.Effect.PURE))];
        }
    }
    return null;
}

module.exports = { defaultOf, expressionOf, constructedFields };