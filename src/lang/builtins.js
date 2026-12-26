'use strict';

/**
 * The closed built-in world of the ALAM definition language, mirrored from the compiler: the type namespace, the sums with their path roots, the record descriptors, the event catalogue, the environment-reading functions, and the signatures of the intrinsics.
 *
 * Every concrete event carries the two fields of the base event first. The path root 'Duration' addresses the duration-term sum in the value namespace, while the type name 'Duration' denotes the primitive finite span; the two namespaces are disjoint. Every value is frozen. The test suite holds the names in agreement with the vocabulary tables.
 *
 * The module does not depend on the editor API.
 */

const T = require('./types');

const COMMON = Object.freeze([T.field('subject', T.ACCOUNT), T.field('subject_name', T.TEXT)]);

/** Builds one catalogue entry: the common fields followed by the event's own, so no entry can omit or reorder the common prefix. */
function declare(name, ...own) {
    return T.event(name, [...COMMON, ...own]);
}

/** The base event type every concrete event is assignable to. */
const ANY_EVENT = T.event('Event', [...COMMON]);

const EVENTS = new Map([
    declare('Chat', T.field('message', T.TEXT), T.field('length', T.INT)),
    declare('Break', T.field('block', T.TEXT)),
    declare('Login', T.field('ip', T.TEXT)),
    declare('Evasion', T.field('score', T.REAL), T.field('banned', T.TEXT)),
    declare('Command', T.field('command', T.TEXT), T.field('args', T.TEXT)),
    declare('Place', T.field('block', T.TEXT)),
    declare('Death', T.field('killer', T.TEXT), T.field('cause', T.TEXT)),
    declare('Kill', T.field('victim', T.TEXT)),
    declare('Quit'),
    declare('Sign', T.field('text', T.TEXT)),
    declare('Anvil', T.field('name', T.TEXT)),
    declare('Book', T.field('title', T.TEXT), T.field('pages', T.INT)),
].map((entry) => [entry.name, entry]));

const nullary = (name) => T.ctor(name, []);

const MEASURE = T.sum('Measure', ['WARN', 'CENSURE', 'MUTE', 'KICK', 'QUARANTINE', 'SUSPENSION', 'CUSTODY'].map(nullary));

const DURATION_TERM = T.sum('Duration', [T.ctor('Fixed', [T.field('value', T.DURATION)]), nullary('Permanent')]);

const ESCALATION = T.sum('Escalation', [nullary('None'), T.ctor('Steps', [T.field('steps', T.list(DURATION_TERM))])]);

const ANNOTATION = T.sum('Annotation', [
    T.ctor('Notify', [T.field('channel', T.TEXT)]),
    nullary('Evidence'), nullary('Escalate'), nullary('Silent'), nullary('Shadow'), nullary('Ghost'), nullary('Rubberband'),
    nullary('Transcript'),
    T.ctor('Reason', [T.field('text', T.TEXT)]),
    T.ctor('Link', [T.field('ref', T.TEXT)]),
    T.ctor('Depart', [T.field('ground', T.TEXT)]),
    T.ctor('WarnFirst', [T.field('count', T.INT)]),
    T.ctor('Decay', [T.field('window', T.DURATION)]),
    T.ctor('Stay', [T.field('window', T.DURATION)]),
    T.ctor('Tariff', [T.field('floor', T.DURATION)]),
    T.ctor('Probation', [T.field('window', T.DURATION)]),
]);

const ATTRIBUTION = T.sum('Attribution', [nullary('System'), T.ctor('Staff', [T.field('name', T.TEXT)])]);

const DRY_RUN = T.sum('DryRun', [nullary('InheritSafety'), nullary('Forced')]);

const GROUP_BY = T.sum('GroupBy', [nullary('Subject'), nullary('Global'), T.ctor('Field', [T.field('name', T.TEXT)])]);

const TRIGGER = T.sum('Trigger', [
    nullary('Atomic'),
    T.ctor('Cooled', [T.field('every', T.DURATION)]),
    T.ctor('Repeated', [T.field('count', T.INT), T.field('within', T.DURATION), T.field('group_by', GROUP_BY)]),
    T.ctor('Sequence', [T.field('within', T.DURATION), T.field('group_by', GROUP_BY), T.field('steps', T.list(T.step(ANY_EVENT)))]),
]);

/** The total sanction descriptor. */
const SANCTION = T.rec('Sanction', [
    T.field('target', T.ACCOUNT), T.field('layout', T.TEXT), T.field('cite', T.list(T.RULE)), T.field('measure', MEASURE),
    T.field('duration', DURATION_TERM), T.field('escalation', ESCALATION), T.field('annotations', T.list(ANNOTATION)),
    T.field('attribution', ATTRIBUTION), T.field('dry_run', DRY_RUN),
]);

/** The total layout descriptor. */
const LAYOUT = T.rec('Layout', [
    T.field('key', T.TEXT), T.field('rule', T.RULE), T.field('reason', T.TEXT), T.field('measure', MEASURE),
    T.field('duration', DURATION_TERM), T.field('escalation', ESCALATION), T.field('annotations', T.list(ANNOTATION)),
]);

/** Type of the always-true guard constant 'Guard::Always'. */
const ALWAYS_GUARD = T.func([ANY_EVENT], T.BOOL, T.Effect.QUERY);

const TYPE_NAMESPACE = new Map([
    ['Bool', T.BOOL], ['Int', T.INT], ['Real', T.REAL], ['Text', T.TEXT], ['Duration', T.DURATION], ['Rule', T.RULE],
    ['Account', T.ACCOUNT], ['Measure', MEASURE], ['Sanction', SANCTION], ['Layout', LAYOUT],
]);

const SUM_ROOTS = new Map([MEASURE, DURATION_TERM, ESCALATION, ANNOTATION, ATTRIBUTION, DRY_RUN, GROUP_BY, TRIGGER].map((s) => [s.name, s]));

const FUNCTIONS = new Map([
    ['precedent', T.func([T.ACCOUNT, T.RULE], T.INT, T.Effect.QUERY)],
    ['fingerprint_score', T.func([T.ACCOUNT], T.REAL, T.Effect.QUERY)],
    ['is_online', T.func([T.ACCOUNT], T.BOOL, T.Effect.QUERY)],
    ['is_staff', T.func([T.ACCOUNT], T.BOOL, T.Effect.QUERY)],
    ['now', T.func([], T.INT, T.Effect.QUERY)],
]);

/** Signatures of the intrinsics. An intrinsic polymorphic over a small type family lists one signature per member. */
const INTRINSICS = new Map(Object.entries({
    concat: ['concat(Text, Text) -> Text'],
    lower: ['lower(Text) -> Text'],
    upper: ['upper(Text) -> Text'],
    trim: ['trim(Text) -> Text'],
    contains: ['contains(Text, Text) -> Bool', 'contains(T[], T) -> Bool'],
    starts_with: ['starts_with(Text, Text) -> Bool'],
    ends_with: ['ends_with(Text, Text) -> Bool'],
    replace: ['replace(Text, Text, Text) -> Text'],
    substring: ['substring(Text, Int, Int) -> Text'],
    length: ['length(Text) -> Int', 'length(T[]) -> Int'],
    text: ['text(Int | Real | Bool | Duration | Text | Rule | Account | sum) -> Text'],
    to_real: ['to_real(Int) -> Real'],
    round: ['round(Real) -> Int'],
    floor: ['floor(Real) -> Int'],
    ceil: ['ceil(Real) -> Int'],
    min: ['min(T, T) -> T  // T: Int | Real | Duration'],
    max: ['max(T, T) -> T  // T: Int | Real | Duration'],
    abs: ['abs(Int) -> Int', 'abs(Real) -> Real'],
    any: ['any(T[], (T) -> Bool) -> Bool'],
    all: ['all(T[], (T) -> Bool) -> Bool'],
    filter: ['filter(T[], (T) -> Bool) -> T[]'],
    map: ['map(T[], (T) -> U) -> U[]'],
}).map(([name, signatures]) => [name, Object.freeze(signatures)]));

/** Names of the primitive types admissible as template parameters. */
const TEMPLATE_PRIMS = Object.freeze(new Set(['Int', 'Text', 'Duration', 'Rule']));

/** Resolves a type-namespace name, or null when unknown. */
function typeNamed(name) {
    return TYPE_NAMESPACE.get(name) ?? null;
}

/** Resolves a sum by value-namespace path root, or null when unknown. */
function sumByRoot(root) {
    return SUM_ROOTS.get(root) ?? null;
}

/** Resolves a concrete event type by name, or null when unknown. */
function event(name) {
    return EVENTS.get(name) ?? null;
}

/** Resolves the type of an environment-reading function by name, or null when unknown. */
function fn(name) {
    return FUNCTIONS.get(name) ?? null;
}

/** Resolves the signatures of an intrinsic by name, or null when the name is not intrinsic. */
function intrinsic(name) {
    return INTRINSICS.get(name) ?? null;
}

module.exports = {
    ANY_EVENT, MEASURE, DURATION_TERM, ESCALATION, ANNOTATION, ATTRIBUTION, DRY_RUN, GROUP_BY, TRIGGER, SANCTION, LAYOUT,
    ALWAYS_GUARD, TEMPLATE_PRIMS, typeNamed, sumByRoot, event, fn, intrinsic,
    eventNames: () => [...EVENTS.keys()],
    functionNames: () => [...FUNCTIONS.keys()],
    intrinsicNames: () => [...INTRINSICS.keys()],
};