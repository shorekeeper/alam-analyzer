'use strict';

// Exercises the dispatch order: candidates by event across units, priorities, rules of imported sources, what an exclusive rule suppresses, and the lens that stands for it.

const test = require('node:test');
const assert = require('node:assert/strict');

const { analyze } = require('../src/lang/analyze');
const crossref = require('../src/lang/crossref');
const dispatching = require('../src/lang/dispatch');
const { lenses } = require('../src/lang/lenses');

const BODY = ' { condition { trigger = Trigger::Atomic; guard = Guard::Always; } => verdict = (e) -> e; }\n';

const SOURCES = [
    { file: '/d/c.alam', origin: 'c.alam', text: 'import "lib/l.alam";\nautomaton third { use shared; }\n' },
    { file: '/d/lib/l.alam', origin: 'lib/l.alam', text: 'rule<Chat> shared exclusive' + BODY + 'automaton libauto { use shared; }\n' },
    { file: '/d/b.alam', origin: 'b.alam', text: 'rule<Chat> top exclusive' + BODY + 'rule<Quit> q exclusive' + BODY + 'automaton strict { priority 5; use top; use q; }\n' },
    { file: '/d/a.alam', origin: 'a.alam', text: 'rule<Chat> low' + BODY + 'automaton base { use low; }\n' },
];

const units = crossref.analyzeAll(SOURCES);
const byEvent = dispatching.order(units);
const named = (list) => list.map((candidate) => candidate.automaton + '.' + candidate.rule);

test('candidates are ordered by priority, then by unit name and declaration', () => {
    assert.deepEqual([...byEvent.keys()], ['Chat', 'Quit']);
    assert.deepEqual(named(byEvent.get('Chat')), ['strict.top', 'base.low', 'third.shared']);
    assert.deepEqual(named(byEvent.get('Quit')), ['strict.q']);
    const [top, , shared] = byEvent.get('Chat');
    assert.deepEqual([top.priority, top.exclusive, top.origin, top.at], [5, true, 'b.alam', { line: 1, column: 12, endLine: 1, endColumn: 15 }]);
    // A rule of an imported source is a candidate of the automaton that uses it, and is declared where the source declares it.
    assert.deepEqual([shared.file, shared.ruleFile, shared.exclusive], ['/d/c.alam', '/d/lib/l.alam', true]);
});

test('an automaton stands where its first candidate of each event stands', () => {
    assert.deepEqual(dispatching.standing(byEvent, '/d/b.alam', 'strict'),
        [{ event: 'Chat', position: 1, total: 3 }, { event: 'Quit', position: 1, total: 1 }]);
    assert.deepEqual(dispatching.standing(byEvent, '/d/c.alam', 'third'), [{ event: 'Chat', position: 3, total: 3 }]);
    // An automaton of a source in a subdirectory is never planned.
    assert.deepEqual(dispatching.standing(byEvent, '/d/lib/l.alam', 'libauto'), []);
});

test('an exclusive rule suppresses the candidates ordered after it', () => {
    const top = dispatching.suppressed(byEvent, '/d/b.alam', 'top');
    assert.deepEqual(top.map((row) => [row.automaton, row.origin, row.event, named(row.after)]), [['strict', 'b.alam', 'Chat', ['base.low', 'third.shared']]]);
    assert.deepEqual(dispatching.suppressed(byEvent, '/d/b.alam', 'q').map((row) => row.after.length), [0]);
    assert.deepEqual(dispatching.suppressed(byEvent, '/d/lib/l.alam', 'shared').map((row) => [row.automaton, row.after.length]), [['third', 0]]);
    assert.deepEqual(dispatching.suppressed(byEvent, '/d/a.alam', 'low').map((row) => row.after.length), [0]);
    assert.deepEqual(dispatching.suppressed(byEvent, '/d/a.alam', 'absent'), []);
});

test('an exclusive sequence suppresses only on the event that completes it', () => {
    const sequence = crossref.analyzeAll([{
        file: '/d/s.alam', origin: 's.alam',
        text: 'rule<Break, Chat> seq exclusive' + BODY + 'rule<Break> brk' + BODY + 'rule<Chat> cht' + BODY + 'automaton a { use seq; use brk; use cht; }\n',
    }]);
    const rows = dispatching.suppressed(dispatching.order(sequence), '/d/s.alam', 'seq');
    assert.deepEqual(rows.map((row) => [row.event, row.holds, named(row.after)]), [['Break', false, []], ['Chat', true, ['a.cht']]]);
});

test('the exclusivity marks of a unit are found by position', () => {
    const analysis = units[2].analysis;
    assert.deepEqual(dispatching.exclusives(analysis).map((mark) => mark.name), ['top', 'q']);
    assert.deepEqual(dispatching.exclusiveAt(analysis, 1, 16), { name: 'top', span: { line: 1, column: 16, endLine: 1, endColumn: 25 } });
    assert.equal(dispatching.exclusiveAt(analysis, 1, 12), null);
    assert.equal(dispatching.exclusiveAt(analysis, 1, 25), null);
    assert.deepEqual(dispatching.exclusives(units[3].analysis), []);
});

test('an automaton of a planned unit carries the dispatch lens', () => {
    const source = 'rule<Chat> r' + BODY + 'automaton a { use r; }\n';
    const kinds = (context) => lenses(analyze(source, context)).filter((lens) => lens.name === 'a').map((lens) => lens.kind);
    assert.deepEqual(kinds({}), ['references', 'members', 'dispatch']);
    assert.deepEqual(kinds({ origin: 'main.alam' }), ['references', 'members', 'dispatch']);
    assert.deepEqual(kinds({ origin: 'lib/x.alam' }), ['references', 'members']);
});

test('the order is total over units with faults', () => {
    const faulty = crossref.analyzeAll([
        { file: '/d/x.alam', origin: 'x.alam', text: 'automaton a : zz { use nope; }\nautomaton b { use nope; }\nrule<Chat> r' },
        { file: '/d/y.alam', origin: 'y.alam', text: '}}}' },
    ]);
    assert.doesNotThrow(() => dispatching.order(faulty));
    assert.equal(dispatching.order(faulty).size, 0);
    assert.equal(dispatching.order([]).size, 0);
});