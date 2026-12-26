'use strict';

// Exercises expansions and queries: the body of a template instance with its arguments in place, the layouts an expansion stamps in the notation of the layout file, and the answers to queries written as comments.

const test = require('node:test');
const assert = require('node:assert/strict');

const { analyze } = require('../src/lang/analyze');
const { expansionAt } = require('../src/lang/expansion');
const layouts = require('../src/lang/layouts');
const { queries } = require('../src/lang/queries');
const yaml = require('../src/lang/yaml');

/** Expands at the first occurrence of a text in a source. */
function expandAt(source, needle) {
    const offset = source.indexOf(needle);
    assert.ok(offset >= 0, needle);
    const before = source.slice(0, offset);
    return expansionAt(analyze(source), before.split('\n').length, offset - before.lastIndexOf('\n'));
}

const TEMPLATES = 'template<Int N> guard g = (e) -> N > 0;\ntemplate<> guard g<1..5> = (e) -> N + 1 > 2;\ntemplate<Int N> guard h = (e) -> N * 2 > 0;\n';
const using = (guard) => TEMPLATES + 'rule<Chat> r { condition { trigger = Trigger::Atomic; guard = (e) -> ' + guard + '; } => verdict = (e) -> e; }\n';

test('a template instance expands to the selected body with its arguments in place', () => {
    assert.deepEqual(expandAt(using('g<3>(e)'), 'g<3>'), { kind: 'template', title: 'g<3> -> <1..5>', text: '(e) -> 3 + 1 > 2\n' });
    assert.deepEqual(expandAt(using('g<9>(e)'), 'g<9>'), { kind: 'template', title: 'g<9> -> primary', text: '(e) -> 9 > 0\n' });
    // An operator expression keeps its grouping where it replaces a name.
    assert.deepEqual(expandAt(using('h<1 + 1>(e)'), 'h<1'), { kind: 'template', title: 'h<1 + 1> -> primary', text: '(e) -> (1 + 1) * 2 > 0\n' });
    assert.equal(expandAt(using('g<3>(e)'), 'Trigger'), null);
});

const STAMPING = 'schema Row { Text key; }\nmatrix<Row> rows { row("k"); }\n'
    + 'transform<Row -> Layout> mk = (r) -> Layout { .key = r.key, .rule = P.1.1, .reason = "reason", .measure = Measure::MUTE, '
    + '.duration = Duration::Fixed(90m), .escalation = Escalation::Steps({ Duration::Fixed(1h), Duration::Permanent }), '
    + '.annotations = { Annotation::Escalate, Annotation::WarnFirst(2) } };\nexpand mk(rows);\n';

test('an expansion renders the layouts it stamps in the notation of the layout file', () => {
    const found = expandAt(STAMPING, 'expand');
    assert.deepEqual([found.kind, found.title], ['layouts', 'expand mk(rows)']);
    assert.equal(found.text, [
        'layouts:',
        '  k:',
        '    rule: "P.1.1"',
        '    reason: "reason"',
        '    measure: MUTE',
        '    duration: 1h30m',
        '    escalation: [ "1h", "permanent" ]',
        '    annotations:',
        '      - "@escalate"',
        '      - "@warn-first(2)"',
        '',
    ].join('\n'));
    // The text reads back as the definition the expansion stamps.
    const read = layouts.readFile(yaml.parse(found.text)).get('k');
    assert.deepEqual([read.rule, read.measure, read.duration.millis, read.annotations], ['P.1.1', 'MUTE', 5400000n, ['escalate', 'warn-first']]);
    assert.equal(expandAt(STAMPING, 'matrix'), null);
    // A unit with an error is not evaluated, so nothing is known of what it stamps.
    assert.equal(expandAt(STAMPING + 'const Int x = ;', 'expand'), null);
});

test('a query comment is answered from what stands above its caret', () => {
    const source = ['const Int LIMIT = 5;', 'const Int twice = LIMIT + LIMIT;', '//' + ' '.repeat(16) + '^?', '//' + ' '.repeat(22) + '^?'].join('\n');
    assert.deepEqual(queries(analyze(source)), [
        { line: 3, column: 21, label: 'Int = 5', kind: 'value' },
        { line: 4, column: 27, label: 'Int', kind: 'value' },
    ]);
});

test('a query under nothing that can be answered yields no answer', () => {
    assert.deepEqual(queries(analyze('const Int x = 1;\n//^?')), []);
    assert.deepEqual(queries(analyze('const Int x = 1;\n//   ^?')), []);
    assert.deepEqual(queries(analyze('//  ^?\nconst Int x = 1;')), []);
    assert.deepEqual(queries(analyze('const Int x = 1;\n\n//            ^?')), []);
    assert.doesNotThrow(() => queries(analyze('}}}\n// ^?\n"open\n// ^?')));
});