'use strict';

/**
 * Type model of the ALAM definition language.
 *
 * A type is a frozen object discriminated by 'tag'. Named forms (primitives, sums, records, events) compare by name; structural forms (lists, functions, steps, rule shapes) compare component-wise. The 'unknown' form stands for a type name a unit cannot resolve by itself because it may come from an import; it compares by name and is never produced for a unit without imports.
 *
 * The module does not depend on the editor API.
 */

/** Effect classification of an expression position: PURE admits computation only, QUERY admits reads of the enforcement environment. */
const Effect = Object.freeze({ PURE: 'PURE', QUERY: 'QUERY' });

function prim(name) {
    return Object.freeze({ tag: 'prim', name });
}

const BOOL = prim('Bool');
const INT = prim('Int');
const REAL = prim('Real');
const TEXT = prim('Text');
const DURATION = prim('Duration');
const RULE = prim('Rule');
const ACCOUNT = prim('Account');

/** Creates one named, typed component of a record, event, or constructor. */
function field(name, type) {
    return Object.freeze({ name, type });
}

/** Creates one constructor of a sum type; nullary when it has no fields. */
function ctor(name, fields) {
    return Object.freeze({ name, fields: Object.freeze(fields) });
}

/** Creates a nominal sum type; its name doubles as the path root its constructors are addressed under. */
function sum(name, ctors) {
    return Object.freeze({ tag: 'sum', name, ctors: Object.freeze(ctors) });
}

/** Creates a nominal record type with an ordered, mandatory field list. */
function rec(name, fields) {
    return Object.freeze({ tag: 'rec', name, fields: Object.freeze(fields) });
}

/** Creates a nominal event type with an ordered field list. */
function event(name, fields) {
    return Object.freeze({ tag: 'event', name, fields: Object.freeze(fields) });
}

/** Creates a homogeneous list type. */
function list(elem) {
    return Object.freeze({ tag: 'list', elem });
}

/** Creates a function type with the effect its body is granted. */
function func(params, result, effect) {
    return Object.freeze({ tag: 'func', params: Object.freeze(params), result, effect });
}

/** Creates the type of one sequence step bound to an event type. */
function step(of) {
    return Object.freeze({ tag: 'step', event: of });
}

/** Creates the shape of a rule over an ordered event list. */
function ruleShape(events) {
    return Object.freeze({ tag: 'rule', events: Object.freeze(events) });
}

/** Creates the stand-in for a type name that may be declared by an import. */
function unknown(name) {
    return Object.freeze({ tag: 'unknown', name });
}

/**
 * Resolves a constructor of a sum by name.
 *
 * @param {object} of a sum type
 * @param {string} name the constructor name
 * @returns {object|null} the constructor, or null when absent
 */
function ctorOf(of, name) {
    return of.ctors.find((candidate) => candidate.name === name) ?? null;
}

/**
 * Structural-or-nominal type identity.
 *
 * @param {object} a first type
 * @param {object} b second type
 * @returns {boolean} true when the types are the same type
 */
function same(a, b) {
    if (a === b) {
        return true;
    }
    if (a.tag !== b.tag) {
        return false;
    }
    switch (a.tag) {
        case 'prim':
        case 'sum':
        case 'rec':
        case 'event':
        case 'unknown':
            return a.name === b.name;
        case 'list':
            return same(a.elem, b.elem);
        case 'step':
            return a.event.name === b.event.name;
        case 'rule':
            return a.events.length === b.events.length && a.events.every((e, i) => e.name === b.events[i].name);
        case 'func':
            return a.effect === b.effect && same(a.result, b.result) && a.params.length === b.params.length
                && a.params.every((p, i) => same(p, b.params[i]));
        default:
            return false;
    }
}

/**
 * Renders a type the way compiler diagnostics do.
 *
 * @param {object} type the type
 * @returns {string} the display form
 */
function show(type) {
    switch (type.tag) {
        case 'list': return show(type.elem) + '[]';
        case 'step': return 'Step<' + type.event.name + '>';
        case 'rule': return 'Rule<' + type.events.map((e) => e.name).join(', ') + '>';
        case 'func': return '(' + type.params.map(show).join(', ') + ') -> ' + show(type.result);
        default: return type.name;
    }
}

const { BASE_EVENT } = require('../language');

/**
 * Reports whether an effect is permitted under an allowance: PURE is permitted everywhere, QUERY only where QUERY is allowed.
 *
 * @param {string} allowance the effect a position grants
 * @param {string} effect the effect a function carries
 * @returns {boolean} true when the effect does not exceed the allowance
 */
function permits(allowance, effect) {
    return effect === Effect.PURE || allowance === Effect.QUERY;
}

/**
 * Assignability of a value of one type to a position of another. It is identity except on three axes: a concrete event is assignable to the base event, a step over a concrete event to the step over the base event, and a function contravariantly in its parameters, covariantly in its result, and monotonically in its effect. Lists are invariant.
 *
 * @param {object} from the type of the value
 * @param {object} to the type of the position
 * @returns {boolean} true when the assignment is admissible
 */
function assignable(from, to) {
    if (same(from, to)) {
        return true;
    }
    if (from.tag === 'event' && to.tag === 'event') {
        return to.name === BASE_EVENT;
    }
    if (from.tag === 'step' && to.tag === 'step') {
        return to.event.name === BASE_EVENT;
    }
    if (from.tag === 'func' && to.tag === 'func') {
        return from.params.length === to.params.length && from.params.every((p, i) => assignable(to.params[i], p))
            && assignable(from.result, to.result) && permits(to.effect, from.effect);
    }
    return false;
}

/**
 * Reports whether a type mentions a name the unit cannot resolve by itself. Fields of a record are not inspected: a record is usable whatever its fields hold, and a field of unresolved type is detected when it is read.
 *
 * @param {object} type the type
 * @returns {boolean} true when the type is, or is built over, an unresolved name
 */
function hasUnknown(type) {
    switch (type.tag) {
        case 'unknown': return true;
        case 'list': return hasUnknown(type.elem);
        case 'func': return type.params.some(hasUnknown) || hasUnknown(type.result);
        default: return false;
    }
}

module.exports = {
    Effect, BOOL, INT, REAL, TEXT, DURATION, RULE, ACCOUNT,
    field, ctor, sum, rec, event, list, func, step, ruleShape, unknown, ctorOf, same, show, permits, assignable, hasUnknown,
};