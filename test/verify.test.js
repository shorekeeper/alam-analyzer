'use strict';

// Exercises static verification: the invariants of stamped layouts, the checks of sanction descriptors over branches and template instantiations, hazardous patterns, limitation periods, and the facts behind the hover.

const test = require('node:test');
const assert = require('node:assert/strict');

const { analyze } = require('../src/lang/analyze');
const { render } = require('../src/lang/diagnostics');
const { inspect } = require('../src/lang/inspect');
const rulebook = require('../src/lang/rulebook');

const codes = (source, context) => analyze(source, context).diagnostics.map((d) => d.code);

function sanction(measure, term, options = {}) {
    return 'Sanction { .target = e.subject, .layout = ' + (options.layout ?? '""') + ', .cite = { P.2.1 }, .measure = ' + measure
        + ', .duration = ' + term + ', .escalation = ' + (options.escalation ?? 'Escalation::None') + ', .annotations = '
        + (options.annotations ?? '{}') + ', .attribution = Attribution::System, .dry_run = DryRun::InheritSafety }';
}

function chatRule(verdict, options = {}) {
    return 'rule<Chat> r { condition { trigger = ' + (options.trigger ?? 'Trigger::Atomic') + '; guard = ' + (options.guard ?? 'Guard::Always')
        + '; } => verdict = ' + verdict + '; }\nautomaton a { use r; }\n';
}

const layoutUnit = (parts) => 'schema Row { Text key; }\nmatrix<Row> rows { row("k"); }\ntransform<Row -> Layout> mk = (r) -> Layout { .key = '
    + (parts.key ?? 'r.key') + ', .rule = P.1.1, .reason = "reason", .measure = ' + (parts.measure ?? 'Measure::MUTE') + ', .duration = '
    + (parts.duration ?? 'Duration::Fixed(1h)') + ', .escalation = ' + (parts.escalation ?? 'Escalation::None') + ', .annotations = '
    + (parts.annotations ?? '{}') + ' };\nexpand mk(rows);';

test('R002 to R005: invariants of stamped layouts', () => {
    assert.deepEqual(codes(layoutUnit({})), []);
    assert.deepEqual(codes(layoutUnit({ duration: 'Duration::Permanent' })), ['R002']);
    assert.deepEqual(codes(layoutUnit({ measure: 'Measure::KICK' })), ['R002']);
    assert.deepEqual(codes(layoutUnit({ escalation: 'Escalation::Steps({ Duration::Permanent, Duration::Fixed(1d) })' })), ['R003']);
    assert.deepEqual(codes(layoutUnit({ escalation: 'Escalation::Steps({ Duration::Fixed(1d), Duration::Permanent })' })), []);
    assert.deepEqual(codes(layoutUnit({ key: '" "' })), ['R004']);
    assert.deepEqual(codes(layoutUnit({ annotations: '{ Annotation::Reason("x") }' })), ['R005']);
    assert.deepEqual(codes(layoutUnit({ annotations: '{ Annotation::Escalate, Annotation::WarnFirst(2) }' })), []);
});

test('R001: a stamped layout that cites a rule the registry does not hold', () => {
    const rules = rulebook.read('rules:\n  "P.2.1": "b"\n');
    assert.deepEqual(codes(layoutUnit({}), { rules }), ['R001', 'A004']);
});

test('R006: the temporal invariant of a sanction without a layout', () => {
    assert.deepEqual(codes(chatRule('(e) -> ' + sanction('Measure::WARN', 'Duration::Permanent'))), []);
    assert.deepEqual(analyze(chatRule('(e) -> ' + sanction('Measure::MUTE', 'Duration::Permanent'))).diagnostics.map((d) => d.message),
        ["rule 'r': temporal measure MUTE requires Duration::Fixed"]);
    assert.deepEqual(codes(chatRule('(e) -> ' + sanction('Measure::KICK', 'Duration::Fixed(1h)'))), ['R006']);
    assert.deepEqual(codes(chatRule('(e) -> ' + sanction('Measure::MUTE', 'Duration::Fixed(0s)'))), ['R006']);
    assert.deepEqual(codes(chatRule('(e) -> ' + sanction('Measure::WARN', 'Duration::Permanent', { annotations: '{ Annotation::Tariff(1h) }' }))), ['R006']);
});

test('a layout supplies the duration', () => {
    assert.deepEqual(codes(chatRule('(e) -> ' + sanction('Measure::MUTE', 'Duration::Permanent', { layout: '"toxic"' }))), []);
});

test('branches: one varying field is checked per branch, two degrade to W007', () => {
    const term = 'select { e.length > 10 => Duration::Fixed(1h), otherwise => Duration::Permanent }';
    assert.deepEqual(codes(chatRule('(e) -> ' + sanction('Measure::MUTE', term))), ['R006']);
    const measure = 'select { e.length > 10 => Measure::MUTE, otherwise => Measure::WARN }';
    assert.deepEqual(codes(chatRule('(e) -> ' + sanction(measure, term))), ['W007']);
});

test('W007: what cannot be established statically', () => {
    assert.deepEqual(codes(chatRule('(e) -> ' + sanction('Measure::WARN', 'Duration::Permanent',
        { annotations: 'filter({ Annotation::Silent }, (a) -> true)' }))), ['W007']);
    assert.deepEqual(codes(chatRule('(e) -> ' + sanction('Measure::WARN', 'Duration::Permanent') + ' with { .layout = "x" }')), ['W007']);
});

test('R007 and W006: annotation parameters and a ladder without a layout', () => {
    assert.deepEqual(codes(chatRule('(e) -> ' + sanction('Measure::WARN', 'Duration::Permanent', { annotations: '{ Annotation::WarnFirst(0) }' }))), ['R007']);
    assert.deepEqual(codes(chatRule('(e) -> ' + sanction('Measure::WARN', 'Duration::Permanent', { annotations: '{ Annotation::WarnFirst(2) }' }))), []);
    const ladder = { escalation: 'Escalation::Steps({ Duration::Fixed(1d) })' };
    assert.deepEqual(codes(chatRule('(e) -> ' + sanction('Measure::MUTE', 'Duration::Fixed(1h)', ladder))), ['W006']);
    assert.deepEqual(codes(chatRule('(e) -> ' + sanction('Measure::MUTE', 'Duration::Fixed(1h)', { ...ladder, layout: '"toxic"' }))), []);
});

test('a template body is checked per argument vector, through the selected specialisation', () => {
    const template = 'template<Measure M, Duration D> verdict v = (e) -> ' + sanction('M', 'Duration::Fixed(D)') + ';\n'
        + 'template<> verdict v<Measure::WARN, _> = (e) -> ' + sanction('Measure::WARN', 'Duration::Permanent') + ';\n';
    assert.deepEqual(codes(template + chatRule('(e) -> v<Measure::MUTE, 1h>(e)')), []);
    assert.deepEqual(codes(template + chatRule('(e) -> v<Measure::WARN, 1h>(e)')), []);
    assert.deepEqual(codes(template + chatRule('(e) -> v<Measure::KICK, 1h>(e)')), ['R006']);
    assert.deepEqual(codes(template + chatRule('v<Measure::KICK, 1h>')), ['R006']);
});

test('R010: a hazardous literal pattern, inline or inside a template', () => {
    const verdict = '(e) -> ' + sanction('Measure::WARN', 'Duration::Permanent');
    const [d] = analyze(chatRule(verdict, { guard: '(e) -> e.message ~ "(a+)+"' })).diagnostics;
    assert.equal(render(d), "R010 1:82: rule 'r' matches against a pattern with a nested unbounded quantifier");
    assert.deepEqual(codes('template<Int N> guard g = (e) -> e.subject_name ~ "(x|x)*";\n' + chatRule(verdict, { guard: '(e) -> g<1>(e)' })), ['R010']);
    assert.deepEqual(codes(chatRule(verdict, { guard: '(e) -> e.message ~ "(ab)+"' })), []);
});

test('R011: the trigger window is held to the limitation period of the primary rule', () => {
    const rules = rulebook.read('rules:\n  "P.2.1": { text: "No spam", limitation: 1d }\n  "P.1.1": "Respect"\n');
    const repeated = (within) => chatRule('(e) -> ' + sanction('Measure::WARN', 'Duration::Permanent'),
        { trigger: 'Trigger::Repeated { .count = 3, .within = ' + within + ', .group_by = GroupBy::Subject }' });
    assert.deepEqual(analyze(repeated('2d'), { rules }).diagnostics.map((d) => d.message),
        ["rule 'r': the trigger window of 2d exceeds the limitation period of 1d of rule P.2.1"]);
    assert.deepEqual(codes(repeated('12h'), { rules }), []);
    assert.deepEqual(codes(repeated('2d')), []);
});

test('the facts of a sanction field are described', () => {
    const measure = 'select { e.length > 10 => Measure::MUTE, otherwise => Measure::QUARANTINE }';
    const source = chatRule('(e) -> ' + sanction(measure, 'Duration::Fixed(1h)', { annotations: '{ Annotation::Reason(e.message) }' }));
    const analysis = analyze(source);
    assert.deepEqual(analysis.diagnostics, []);
    const verified = (field) => inspect(analysis, 1, source.indexOf('.' + field + ' =') + 2).verified;
    assert.deepEqual(verified('measure'), { alternatives: ['MUTE', 'QUARANTINE'], dynamic: false });
    assert.deepEqual(verified('duration'), { alternatives: ['Fixed(1h)'], dynamic: false });
    assert.deepEqual(verified('layout'), { alternatives: ['""'], dynamic: false });
    assert.deepEqual(verified('cite'), { alternatives: ['{ P.2.1 }'], dynamic: false });
    assert.deepEqual(verified('annotations'), { alternatives: ['{ Reason(?) }'], dynamic: false });
    assert.deepEqual(verified('target'), { alternatives: [], dynamic: true });
    assert.equal(inspect(analysis, 1, 1).verified, null);
});