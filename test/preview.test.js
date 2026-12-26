'use strict';

// Exercises the preview of what the server does: the command surface of a sanction, the body an instantiation selects, the hints for computed values and parameter names, and the branches behind a temporal violation.

const test = require('node:test');
const assert = require('node:assert/strict');

const { analyze } = require('../src/lang/analyze');
const { inlay } = require('../src/lang/hints');
const layouts = require('../src/lang/layouts');
const rulebook = require('../src/lang/rulebook');
const { selectedAt } = require('../src/lang/select');
const { surface } = require('../src/lang/surface');
const yaml = require('../src/lang/yaml');

function sanction(measure, term, options = {}) {
    return 'Sanction { .target = e.subject, .layout = ' + (options.layout ?? '""') + ', .cite = ' + (options.cite ?? '{ P.2.1 }') + ', .measure = ' + measure
        + ', .duration = ' + term + ', .escalation = ' + (options.escalation ?? 'Escalation::None') + ', .annotations = '
        + (options.annotations ?? '{}') + ', .attribution = Attribution::System, .dry_run = DryRun::InheritSafety }';
}

function chatRule(verdict) {
    return 'rule<Chat> r { condition { trigger = Trigger::Atomic; guard = Guard::Always; } => verdict = ' + verdict + '; }\nautomaton a { use r; }\n';
}

/** Returns the one-based position of an offset in a source. */
function positionOf(source, offset) {
    const before = source.slice(0, offset);
    return [before.split('\n').length, offset - before.lastIndexOf('\n')];
}

const labels = (analysis, kind) => inlay(analysis).filter((hint) => hint.kind === kind).map((hint) => hint.label);

test('a sanction is rendered as the command surface it materialises to', () => {
    const source = chatRule('(e) -> ' + sanction('Measure::MUTE', 'Duration::Fixed(90m)',
        { annotations: '{ Annotation::Notify("staff"), Annotation::Reason(concat("said ", e.message)) }' }));
    const analysis = analyze(source);
    assert.deepEqual(analysis.diagnostics, []);
    const at = source.indexOf('Sanction {');
    const expected = '<target> @count(P.2.1) @measure(MUTE) duration=1h30m @notify(staff) reason=?';
    assert.equal(surface(analysis, 1, at + 1).text, expected);
    assert.equal(surface(analysis, 1, at + 10).text, expected);
    assert.equal(surface(analysis, 1, 1), null);
});

test('alternatives of a field are grouped, and a layout turns the measure into a commutation', () => {
    const text = (descriptor) => {
        const source = chatRule('(e) -> ' + descriptor);
        return surface(analyze(source), 1, source.indexOf('Sanction {') + 1).text;
    };
    assert.equal(text(sanction('select { e.length > 10 => Measure::MUTE, otherwise => Measure::WARN }', 'Duration::Permanent', { layout: '"toxic"' })),
        '<target> ::toxic @count(P.2.1) (@commute(MUTE) | @commute(WARN))');
    assert.equal(text(sanction('Measure::MUTE', 'Duration::Permanent',
        { layout: '"toxic"', cite: '{}', escalation: 'Escalation::Steps({ Duration::Fixed(1d) })' })), '<target> ::toxic @commute(MUTE) @escalate');
    assert.equal(text(sanction('Measure::WARN', 'Duration::Permanent', { annotations: '{ Annotation::Reason("two words"), Annotation::WarnFirst(2) }' })),
        '<target> @count(P.2.1) @measure(WARN) reason="two words" @warn-first(2)');
});

const TEMPLATES = 'template<Measure M, Duration D> verdict v = (e) -> ' + sanction('M', 'Duration::Fixed(D)') + ';\n'
    + 'template<> verdict v<Measure::WARN, _> = (e) -> ' + sanction('Measure::WARN', 'Duration::Permanent') + ';\n'
    + 'template<> verdict v<_, 7d..30d> = (e) -> ' + sanction('M', 'Duration::Fixed(D)') + ';\n';

test('an instantiation leads to the body it selects and names it', () => {
    const chosen = (args) => {
        const source = TEMPLATES + chatRule('(e) -> v<' + args + '>(e)');
        const analysis = analyze(source);
        const [line, column] = positionOf(source, source.lastIndexOf('v<'));
        return [selectedAt(analysis, line, column), labels(analysis, 'value'), labels(analysis, 'parameter')];
    };
    assert.deepEqual(chosen('Measure::MUTE, 14d'), [{ line: 3, column: 20, endLine: 3, endColumn: 21 }, ['-> <_, 7d..30d>'], ['M:', 'D:']]);
    assert.deepEqual(chosen('Measure::WARN, 14d'), [{ line: 2, column: 20, endLine: 2, endColumn: 21 }, ['-> <Measure::WARN, _>'], ['M:', 'D:']]);
    assert.deepEqual(chosen('Measure::MUTE, 1h'), [null, ['-> primary'], ['M:', 'D:']]);
});

test('a constant that is computed shows its value', () => {
    const found = inlay(analyze('const Duration d = 2 * 1h + 30m;\nconst Int n = 5;\nconst Text t = concat("a", "b");\nconst Int[] xs = { 1 };'));
    assert.deepEqual(found.map((hint) => [hint.line, hint.label, hint.kind]), [[1, '= 2h30m', 'value'], [3, '= "ab"', 'value']]);
});

test('constructors of several fields name their arguments', () => {
    assert.deepEqual(labels(analyze('const Trigger t = Trigger::Repeated(3, 1m, GroupBy::Subject);'), 'parameter'), ['count:', 'within:', 'group_by:']);
    assert.deepEqual(labels(analyze('const Trigger t = Trigger::Cooled(30s);'), 'parameter'), []);
});

test('what a layout supplies is shown where the sanction defers to it', () => {
    const context = (annotations) => ({
        rules: rulebook.read('rules:\n  "P.2.4": "c"\n'),
        layouts: layouts.readFile(yaml.parse(['layouts:', '  toxic:', '    rule: "P.2.4"', '    measure: MUTE', '    duration: 3h',
            '    escalation: [ "3h", "1d" ]', '    annotations: ' + annotations].join('\n'))),
        siblings: [],
    });
    const under = (escalation) => chatRule('(e) -> ' + sanction('Measure::MUTE', 'Duration::Permanent', { layout: '"toxic"', cite: '{}', escalation }));
    assert.deepEqual(labels(analyze(under('Escalation::None'), context('[]')), 'value'), ['-> 3h']);
    assert.deepEqual(labels(analyze(under('Escalation::None'), context('[ "@escalate" ]')), 'value'), ['-> 3h, 1d']);
    assert.deepEqual(labels(analyze(under('Escalation::Steps({ Duration::Fixed(30m) })'), context('[]')), 'value'), ['-> 3h, 1d', '-> 3h, 1d']);
    // Without the layouts nothing is known of what the layout supplies.
    assert.deepEqual(labels(analyze(under('Escalation::None')), 'value'), []);
});

test('a temporal violation on some branches names those branches', () => {
    const source = chatRule('(e) -> ' + sanction('Measure::MUTE', 'select { e.length > 10 => Duration::Fixed(1h), otherwise => Duration::Permanent }'));
    const found = analyze(source).diagnostics.find((d) => d.code === 'R006');
    const at = source.indexOf('Duration::Permanent');
    assert.deepEqual(found.related, [{ span: { line: 1, column: at + 1, endLine: 1, endColumn: at + 20 }, message: 'the duration of this branch' }]);
    const plain = analyze(chatRule('(e) -> ' + sanction('Measure::MUTE', 'Duration::Permanent'))).diagnostics.find((d) => d.code === 'R006');
    assert.equal(Object.hasOwn(plain, 'related'), false);
});