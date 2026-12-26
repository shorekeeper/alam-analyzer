'use strict';

// Exercises the code lenses: the uses of every declaration, the membership of automata through parents and overrides, rules of imported sources, and units with faults.

const test = require('node:test');
const assert = require('node:assert/strict');

const { analyze } = require('../src/lang/analyze');
const { lenses } = require('../src/lang/lenses');

const BODY = ' { condition { trigger = Trigger::Atomic; guard = Guard::Always; } => verdict = (e) -> e; }\n';

const SOURCE = 'const Int ONE = 1;\nconst Int two = ONE + ONE;\n'
    + 'rule<Chat> c1' + BODY + 'rule<Chat> c2' + BODY + 'rule<Quit> q' + BODY
    + 'automaton a { use c1; use q; }\nautomaton b : a { override<Chat> use c2; }\nautomaton c : b { use c1; }\n';

const ofKind = (found, kind) => found.filter((lens) => lens.kind === kind);

test('every declaration carries the number of its uses', () => {
    const found = lenses(analyze(SOURCE));
    assert.deepEqual(ofKind(found, 'references').map((lens) => [lens.name, lens.uses, lens.shared]), [
        ['ONE', 2, true], ['two', 0, true], ['c1', 2, true], ['c2', 1, true], ['q', 1, true], ['a', 1, false], ['b', 1, false], ['c', 0, false],
    ]);
    assert.deepEqual(found[0].anchor, { line: 1, column: 1, endLine: 1, endColumn: 6 });
    assert.deepEqual(found[0].at, { line: 1, column: 11, endLine: 1, endColumn: 14 });
});

test('an automaton lists the rules it resolves to, through parents and overrides', () => {
    assert.deepEqual(ofKind(lenses(analyze(SOURCE)), 'members').map((lens) => [lens.name, lens.rules]),
        [['a', ['c1', 'q']], ['b', ['q', 'c2']], ['c', ['q', 'c2', 'c1']]]);
});

test('rules of an imported source are members, and only local declarations carry lenses', () => {
    const context = { origin: 'main.alam', load: (path) => (path === 'lib.alam' ? { text: 'rule<Chat> lr' + BODY, file: '/d/lib.alam' } : null) };
    const source = 'import "lib.alam";\nrule<Quit> q' + BODY + 'rule<Chat> mine' + BODY
        + 'automaton a { use lr; use q; }\nautomaton b : a { override<Chat> use mine; }\n';
    const found = lenses(analyze(source, context));
    assert.deepEqual(ofKind(found, 'references').map((lens) => lens.name), ['q', 'mine', 'a', 'b']);
    assert.deepEqual(ofKind(found, 'members').map((lens) => lens.rules), [['lr', 'q'], ['q', 'mine']]);
});

test('lenses are total over units with faults', () => {
    assert.deepEqual(lenses(analyze('automaton a : zz { use x; }')), []);
    assert.deepEqual(ofKind(lenses(analyze('automaton a { use x; }')), 'members').map((lens) => lens.rules), [[]]);
    for (const source of ['', '}}}', 'automaton a {', 'rule<Chat> r', 'const Int x = ;']) {
        assert.doesNotThrow(() => lenses(analyze(source)), source);
    }
});