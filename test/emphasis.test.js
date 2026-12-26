'use strict';

// Exercises the emphasis of measures and durations by magnitude, and the outcomes of a rule behind its hover.

const test = require('node:test');
const assert = require('node:assert/strict');

const { analyze } = require('../src/lang/analyze');
const { LEVELS, emphasis } = require('../src/lang/emphasis');
const layouts = require('../src/lang/layouts');
const { outcomes } = require('../src/lang/outcomes');
const rulebook = require('../src/lang/rulebook');
const yaml = require('../src/lang/yaml');

/** Renders every mark of a source as 'text:level'. */
function marks(source) {
    const lines = source.split('\n');
    return emphasis(analyze(source)).map((mark) => lines[mark.line - 1].slice(mark.column - 1, mark.column - 1 + mark.length) + ':' + mark.level);
}

function sanction(measure, term) {
    return 'Sanction { .target = e.subject, .layout = "", .cite = {}, .measure = ' + measure + ', .duration = ' + term
        + ', .escalation = Escalation::None, .annotations = {}, .attribution = Attribution::System, .dry_run = DryRun::InheritSafety }';
}

function chatRule(verdict) {
    return 'rule<Chat> r { condition { trigger = Trigger::Atomic; guard = Guard::Always; } => verdict = ' + verdict + '; }\nautomaton a { use r; }\n';
}

test('measures are placed by severity', () => {
    const source = ['WARN', 'CENSURE', 'MUTE', 'KICK', 'QUARANTINE', 'SUSPENSION', 'CUSTODY']
        .map((name, i) => 'const Measure m' + i + ' = Measure::' + name + ';').join('\n');
    assert.deepEqual(marks(source), ['WARN:calm', 'CENSURE:calm', 'MUTE:notable', 'KICK:notable', 'QUARANTINE:notable', 'SUSPENSION:heavy',
        'CUSTODY:terminal']);
    assert.deepEqual(marks('const Measure m = Measure::WARN; const Int x = match (m) { Measure::KICK => 1, _ => 0 };'), ['WARN:calm', 'KICK:notable']);
});

test('durations are placed by span, and a forced dry run is inert', () => {
    const source = ['5m', '1h', '6h', '1d', '7d', '30d', '31d'].map((text, i) => 'const Duration d' + i + ' = ' + text + ';').join('\n');
    assert.deepEqual(marks(source), ['5m:calm', '1h:calm', '6h:notable', '1d:notable', '7d:heavy', '30d:heavy', '31d:terminal']);
    assert.deepEqual(marks('const DryRun a = DryRun::Forced; const DryRun b = DryRun::InheritSafety;'), ['Forced:inert']);
});

test('the window of a trigger is not a term', () => {
    const source = 'rule<Chat> r { condition { trigger = Trigger::Cooled { .every = 30s }; guard = Guard::Always; } => verdict = (e) -> Duration::Fixed(7d); }';
    assert.deepEqual(marks(source), ['7d:heavy']);
});

test('marks carry known levels and are total over malformed input', () => {
    for (const mark of emphasis(analyze('const Measure m = Measure::MUTE; const Duration d = 3h;'))) {
        assert.ok(LEVELS.includes(mark.level), mark.level);
    }
    for (const source of ['', '}}}', 'const Duration d = 3hx;', 'const Measure m = Measure::NOPE;', 'rule<Chat> r { condition { trigger = 30s']) {
        assert.doesNotThrow(() => emphasis(analyze(source)), source);
    }
});

test('a permanent rung of a ladder is terminal', () => {
    assert.deepEqual(marks('const Escalation s = Escalation::Steps({ Duration::Fixed(1d), Duration::Permanent });'), ['1d:notable', 'Permanent:terminal']);
    assert.deepEqual(marks('const Escalation s = Escalation::Steps { .steps = { Duration::Permanent } };'), ['Permanent:terminal']);
});

test('what the layout of a sanction decides is marked as deferred', () => {
    const context = {
        rules: rulebook.read('rules:\n  "P.2.4": "c"\n'),
        layouts: layouts.readFile(yaml.parse(['layouts:', '  toxic:', '    rule: "P.2.4"', '    measure: MUTE', '    duration: 3h'].join('\n'))),
        siblings: [],
    };
    const under = (measure, escalation) => chatRule('(e) -> Sanction { .target = e.subject, .layout = "toxic", .cite = {}, .measure = ' + measure
        + ', .duration = Duration::Permanent, .escalation = ' + escalation + ', .annotations = {}, .attribution = Attribution::System, '
        + '.dry_run = DryRun::InheritSafety }');
    const marksIn = (source, given) => {
        const lines = source.split('\n');
        return emphasis(analyze(source, given)).map((mark) => lines[mark.line - 1].slice(mark.column - 1, mark.column - 1 + mark.length) + ':' + mark.level);
    };
    const commuted = under('Measure::WARN', 'Escalation::Steps({ Duration::Fixed(30m) })');
    assert.deepEqual(marksIn(commuted, context), ['"toxic":deferred', 'WARN:calm', 'WARN:deferred', 'Permanent:deferred', 'Steps:deferred', '30m:calm']);
    // Without the layouts the measure of the layout is not known, so the measure is not marked.
    assert.deepEqual(marksIn(commuted, {}), ['"toxic":deferred', 'WARN:calm', 'Permanent:deferred', 'Steps:deferred', '30m:calm']);
    assert.deepEqual(marksIn(under('Measure::MUTE', 'Escalation::None'), context), ['"toxic":deferred', 'MUTE:notable', 'Permanent:deferred']);
    // A sanction without a layout defers nothing.
    assert.deepEqual(marks(chatRule('(e) -> ' + sanction('Measure::WARN', 'Duration::Permanent'))), ['WARN:calm']);
});

test('the outcomes of a rule list what each descriptor asks for', () => {
    const source = chatRule('(e) -> select { e.length > 10 => ' + sanction('Measure::MUTE', 'Duration::Fixed(1h)') + ', otherwise => '
        + sanction('Measure::WARN', 'Duration::Permanent') + ' }');
    const analysis = analyze(source);
    assert.deepEqual(analysis.diagnostics, []);
    const rows = outcomes(analysis, 1, 12);
    assert.deepEqual(rows.map((row) => [row.measure.alternatives, row.duration.alternatives, row.layout.alternatives, row.annotations.alternatives]), [
        [['MUTE'], ['Fixed(1h)'], ['""'], ['{}']],
        [['WARN'], ['Permanent'], ['""'], ['{}']],
    ]);
    assert.ok(rows.every((row) => row.span.line === 1 && !row.measure.dynamic));
    // A use of the rule in an automaton names the same rule.
    assert.equal(outcomes(analysis, 2, 19).length, 2);
    assert.equal(outcomes(analysis, 1, 1), null);
    assert.equal(outcomes(analysis, 2, 11), null);
});

test('descriptors inside instantiated templates are outcomes; an unverified unit has none', () => {
    const template = 'template<Measure M> verdict v = (e) -> ' + sanction('M', 'Duration::Permanent') + ';\n';
    const analysis = analyze(template + chatRule('(e) -> v<Measure::WARN>(e)'));
    assert.deepEqual(analysis.diagnostics, []);
    assert.deepEqual(outcomes(analysis, 2, 12).map((row) => [row.span.line, row.measure.alternatives]), [[1, ['WARN']]]);
    assert.equal(outcomes(analyze(chatRule('(e) -> 1')), 1, 12), null);
});