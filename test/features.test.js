'use strict';

// Exercises the editor-independent halves of the syntax features: position lookup, the syntax description behind the hover, the outline, folding ranges, and duration decoding.

const test = require('node:test');
const assert = require('node:assert/strict');

const { analyze } = require('../src/lang/analyze');
const duration = require('../src/lang/duration');
const { folds } = require('../src/lang/folds');
const { inspect } = require('../src/lang/inspect');
const { tokenAt, pathAt } = require('../src/lang/locate');
const { outline } = require('../src/lang/outline');

test('durations decode exactly and render canonically', () => {
    assert.equal(duration.millis('1d12h30m'), 131400000n);
    assert.equal(duration.millis('90m'), 5400000n);
    assert.equal(duration.format(5400000n), '1h30m');
    assert.equal(duration.format(0n), '0s');
    assert.equal(duration.format(duration.millis('2w3s')), '2w3s');
});

test('a position resolves to its token; trivia and the end of input resolve to none', () => {
    const { tokens } = analyze('ab  cd.e');
    assert.equal(tokenAt(tokens, 1, 1, false), 0);
    assert.equal(tokenAt(tokens, 1, 2, false), 0);
    assert.equal(tokenAt(tokens, 1, 3, false), -1);
    assert.equal(tokenAt(tokens, 1, 3, true), 0);
    assert.equal(tokenAt(tokens, 1, 4, true), -1);
    assert.equal(tokenAt(tokens, 1, 7, true), 2);
    assert.equal(tokenAt(tokens, 1, 9, false), -1);
    assert.equal(tokenAt(tokens, 1, 9, true), 3);
    assert.equal(tokenAt(tokens, 2, 1, true), -1);
});

test('the node chain of a token runs from the declaration inwards', () => {
    const { declarations } = analyze('const Int x = f(1 + 2);');
    assert.deepEqual(pathAt(declarations, 8).map((step) => step.role + ' ' + step.node.kind),
        ['decl Const', 'init Call', 'args Binary', 'right IntLit']);
    assert.deepEqual(pathAt(declarations, 99), []);
});

test('a literal is described with its value, its productions, and its path', () => {
    const info = inspect(analyze('const Duration d = 90m;'), 1, 20);
    assert.equal(info.token.kind, 'DURATION');
    assert.deepEqual(info.token.span, { line: 1, column: 20, endLine: 1, endColumn: 23 });
    assert.equal(info.value, '5400000 ms = 1h30m');
    assert.deepEqual(info.productions, ['primary', 'const-decl']);
    assert.deepEqual(info.node, { production: 'primary', span: { line: 1, column: 20, endLine: 1, endColumn: 23 }, tokens: 1 });
    assert.deepEqual(info.path, [{ role: 'decl', production: 'const-decl', name: 'd' }, { role: 'init', production: 'primary', name: '' }]);
});

test('values are shown only where they add to the lexeme', () => {
    assert.equal(inspect(analyze('const Int x = 7;'), 1, 15).value, null);
    assert.equal(inspect(analyze('const Int x = 007;'), 1, 15).value, '7');
    assert.equal(inspect(analyze('const Real x = 0.50;'), 1, 16).value, '0.5');
    assert.equal(inspect(analyze('const Text x = "a\\nb";'), 1, 16).value, 'length() = 3');
    assert.equal(inspect(analyze('const Duration x = 1h30m;'), 1, 20).value, '5400000 ms');
});

test('the constraint keyword of a template names its block', () => {
    const info = inspect(analyze('template<Int N> where { N >= 0; } guard g = (e) -> true;'), 1, 17);
    assert.equal(info.token.kind, 'KW_WHERE');
    assert.deepEqual(info.productions, ['where-block', 'template-decl']);
});

test('names in a path identify members, paths, and automaton items', () => {
    const analysis = analyze('automaton a { use r; }\nconst Int x = M::A.b;');
    assert.deepEqual(inspect(analysis, 1, 19).path.map((step) => step.production + ' ' + step.name), ['automaton-decl a', 'use-item r']);
    assert.deepEqual(inspect(analysis, 2, 15).path.map((step) => step.production + ' ' + step.name),
        ['const-decl x', 'member .b', 'path-seg M::A']);
});

test('a token of an abandoned declaration is described without a node', () => {
    const info = inspect(analyze('const Int x = ;'), 1, 1);
    assert.deepEqual(info.productions, ['const-decl']);
    assert.equal(info.node, null);
    assert.deepEqual(info.path, []);
    assert.equal(inspect(analyze('const Int x = ;'), 1, 6), null);
});

test('the outline lists declarations with their parts', () => {
    const { tokens, declarations } = analyze([
        'import "lib/a.alam";',
        'const Int[] xs = { 1 };',
        'schema Row { Text key; }',
        'matrix<Row> rows { row("a"); row("b"); }',
        'transform<Row -> Layout> mk = (r) -> r;',
        'expand mk(rows);',
        'template<Measure M, Duration D> verdict v = (e) -> e;',
        'template<> verdict v<Measure::WARN, _> = (e) -> e;',
        'rule<Chat> r exclusive { condition { trigger = Trigger::Atomic; guard = Guard::Always; } => verdict = (e) -> e; }',
        'automaton a : b { priority 5; use r; override<Chat> use r; }',
    ].join('\n'));
    const project = (entry) => [entry.kind, entry.name, entry.detail, entry.children.map(project)];
    assert.deepEqual(outline(tokens, declarations).map(project), [
        ['import', '"lib/a.alam"', '', []],
        ['constant', 'xs', 'Int[]', []],
        ['schema', 'Row', '', [['field', 'key', 'Text', []]]],
        ['matrix', 'rows', 'Row[2]', []],
        ['function', 'mk', 'Row -> Layout', []],
        ['expansion', 'mk(rows)', '', []],
        ['template', 'v', 'verdict <Measure M, Duration D>', []],
        ['template', 'v<Measure::WARN, _>', 'verdict', []],
        ['rule', 'r', '<Chat> exclusive', [
            ['clause', 'trigger', 'Trigger::Atomic', []],
            ['clause', 'guard', 'Guard::Always', []],
            ['clause', 'verdict', '(e) -> e', []],
        ]],
        ['automaton', 'a', ': b priority 5', [['use', 'r', '', []], ['override', 'r', 'override<Chat>', []]]],
    ]);
});

test('every outline entry lies inside its parent and holds its name', () => {
    const { tokens, declarations } = analyze('rule<Chat> r { condition { trigger = a; guard = b; } => verdict = c; }\nautomaton a { use r; }');
    const check = (entry, parent) => {
        assert.ok(entry.name.length > 0);
        assert.ok(entry.first <= entry.nameAt && entry.nameAt <= entry.last, entry.name);
        if (parent !== null) {
            assert.ok(parent.first <= entry.first && entry.last <= parent.last, entry.name);
        }
        entry.children.forEach((child) => check(child, entry));
    };
    outline(tokens, declarations).forEach((entry) => check(entry, null));
});

test('bracket pairs fold; a closing bracket that leads its line stays visible', () => {
    const { tokens } = analyze('rule<Chat> r {\n    condition {\n        x\n    }\n}\nf(a,\n  b)\n');
    assert.deepEqual(folds(tokens), [
        { startLine: 1, endLine: 4, kind: 'region' },
        { startLine: 2, endLine: 3, kind: 'region' },
        { startLine: 6, endLine: 7, kind: 'region' },
    ]);
});

test('an unclosed inner bracket does not unpair the brackets around it', () => {
    assert.deepEqual(folds(analyze('a {\n  (\n}\n').tokens), [{ startLine: 1, endLine: 2, kind: 'region' }]);
    assert.deepEqual(folds(analyze(')\n}\n{ }').tokens), []);
});

test('comment runs and block comments fold; a trailing comment does not join a run', () => {
    const { tokens } = analyze('// a\n// b\nconst Int x = 1; // t\n// c\n\n// d\n// e\n/*\n f\n*/\n');
    assert.deepEqual(folds(tokens), [
        { startLine: 1, endLine: 2, kind: 'comment' },
        { startLine: 6, endLine: 7, kind: 'comment' },
        { startLine: 8, endLine: 10, kind: 'comment' },
    ]);
});