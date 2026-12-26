'use strict';

// Exercises compile-time evaluation: operators and intrinsics, the evaluation diagnostics, template instantiation, trigger validation, expansion, and automaton resolution.

const test = require('node:test');
const assert = require('node:assert/strict');

const { analyze } = require('../src/lang/analyze');
const { render } = require('../src/lang/diagnostics');

const codes = (source, context) => analyze(source, context).diagnostics.map((d) => d.code);

/** Returns the value of a constant of a source that must analyse without diagnostics. */
function constant(source, name = 'v') {
    const analysis = analyze(source);
    assert.deepEqual(analysis.diagnostics.map(render), [], source);
    return analysis.evaluation.constants.get(name);
}

const sanction = (subject) => 'Sanction { .target = ' + subject + '.subject, .layout = "", .cite = {}, .measure = Measure::WARN, '
    + '.duration = Duration::Permanent, .escalation = Escalation::None, .annotations = {}, .attribution = Attribution::System, '
    + '.dry_run = DryRun::InheritSafety }';

function rule(name, events, trigger, guard = null) {
    const params = events.split(',').map((_, i) => 'p' + i).join(', ');
    return 'rule<' + events + '> ' + name + ' { condition { trigger = ' + trigger + '; guard = ' + (guard ?? '(' + params + ') -> true')
        + '; } => verdict = (' + params + ') -> ' + sanction('p0') + '; }\n';
}

const layoutUnit = (rows) => 'schema Row { Text key; }\nmatrix<Row> rows { ' + rows.map((k) => 'row("' + k + '");').join(' ') + ' }\n'
    + 'transform<Row -> Layout> mk = (r) -> Layout { .key = concat("k_", r.key), .rule = P.1.1, .reason = "reason", .measure = Measure::MUTE, '
    + '.duration = Duration::Fixed(1h), .escalation = Escalation::None, .annotations = {} };\nexpand mk(rows);';

test('text intrinsics compose', () => {
    assert.equal(constant('const Text v = concat(lower("AB"), text(3));').value, 'ab3');
    assert.equal(constant('const Text v = replace("x y", " ", "-");').value, 'x-y');
    assert.equal(constant('const Text v = substring("abcd", 1, 3);').value, 'bc');
    assert.equal(constant('const Text v = trim("  t  ");').value, 't');
});

test('text renders every scalar', () => {
    assert.equal(constant('const Text v = text(36h);').value, '1d12h');
    assert.equal(constant('const Text v = text(Measure::MUTE);').value, 'MUTE');
    assert.equal(constant('const Text v = text(1 < 2);').value, 'true');
    assert.equal(constant('const Text v = text(P.2.1);').value, 'P.2.1');
    assert.equal(constant('const Text v = text(2.5);').value, '2.5');
    assert.equal(constant('const Text v = text(to_real(3));').value, '3.0');
});

test('integer arithmetic is exact and checked', () => {
    assert.equal(constant('const Int v = 7 % 3;').value, 1n);
    assert.equal(constant('const Int v = -7 % 3;').value, -1n);
    assert.equal(constant('const Int v = -7 / 2;').value, -3n);
    assert.deepEqual(codes('const Int v = 7 % 0;'), ['V005']);
    assert.deepEqual(codes('const Int v = 9223372036854775807 + 1;'), ['V006']);
});

test('rounding, ordering, and duration arithmetic', () => {
    assert.equal(constant('const Int v = round(2.5);').value, 3n);
    assert.equal(constant('const Int v = floor(2.9);').value, 2n);
    assert.equal(constant('const Int v = ceil(2.1);').value, 3n);
    assert.equal(constant('const Int v = abs(-3);').value, 3n);
    assert.equal(constant('const Duration v = max(1h, 2h);').millis, 7200000n);
    assert.equal(constant('const Duration v = 2 * 1h + 30m;').millis, 9000000n);
    assert.deepEqual(codes('const Duration v = 1h - 2h;'), ['V008']);
    assert.deepEqual(codes('const Text v = substring("ab", 1, 5);'), ['V018']);
});

test('collection intrinsics apply closures', () => {
    assert.equal(constant('const Int v = length(filter({1, 2, 3}, (x) -> x > 1));').value, 2n);
    assert.deepEqual(constant('const Int[] v = map({1, 2}, (x) -> x * 10);').items.map((item) => item.value), [10n, 20n]);
    assert.equal(constant('const Bool v = any({1, 2}, (x) -> x == 2);').value, true);
    assert.equal(constant('const Bool v = all({1, 2}, (x) -> x == 2);').value, false);
    assert.equal(constant('const Bool v = contains({"a", "b"}, "b");').value, true);
});

test('select, bindings, and match follow source order', () => {
    assert.equal(constant('const Int n = 5; const Int v = select { n > 10 => 1, n > 3 => 2, otherwise => 0 };').value, 2n);
    assert.equal(constant('const Int v = a * b where { a = 2, b = a + 1 };').value, 6n);
    assert.equal(constant('const Int a = 1; const Int v = a where { a = a + 1 };').value, 2n);
    assert.equal(constant('const Int n = 1; const Int v = match (n) { 1 where n > 5 => 1, 1 where n > 0 => 2, _ => 0 };').value, 2n);
    assert.equal(constant('const Measure m = Measure::KICK; const Int v = match (m) { Measure::KICK => 7, _ => 0 };').value, 7n);
});

test('a failing declaration is abandoned alone; what reads it is skipped silently', () => {
    const analysis = analyze('const Int a = 1 / 0; const Int b = 2; const Int c = a + 1;');
    assert.deepEqual(analysis.diagnostics.map((d) => d.code), ['V005']);
    assert.deepEqual([...analysis.evaluation.constants.keys()], ['b']);
    assert.equal(analysis.verification, null);
});

test('a text match is evaluated when both pattern dialects read the pattern alike', () => {
    assert.equal(constant('const Bool v = "abc123" ~ "[0-9]+";').value, true);
    assert.equal(constant('const Bool v = "abc" ~ "^b";').value, false);
    const skipped = analyze('const Bool v = "a" ~ "a$";');
    assert.deepEqual(skipped.diagnostics, []);
    assert.equal(skipped.evaluation.constants.has('v'), false);
    assert.equal(skipped.evaluation.complete, false);
    assert.deepEqual(codes('const Text p = "("; const Bool v = "a" ~ p;'), ['V015']);
});

test('replacing the empty text inserts around every character', () => {
    assert.equal(constant('const Text v = replace("ab", "", "-");').value, '-a-b-');
    assert.equal(constant('const Text v = replace("", "", "-");').value, '-');
});

test('V012: unbounded recursion ends at the depth bound', () => {
    assert.deepEqual(codes('transform<Int -> Int> f = (n) -> f(n); const Int v = f(1);'), ['V012']);
});

test('V003: a compile-time instantiation tests the constraints', () => {
    const template = 'template<Int N> where { N > 0; } guard g = (e) -> true;\ntemplate<> guard g<5> = (e) -> false;\n';
    assert.deepEqual(codes(template + rule('r', 'Chat', 'Trigger::Atomic', 'g<0>') + 'automaton a { use r; }'), ['V003']);
    assert.deepEqual(codes(template + rule('r', 'Chat', 'Trigger::Atomic', 'g<5>') + 'automaton a { use r; }'), []);
});

test('V001 and V002: triggers are held to the events of their rule', () => {
    assert.deepEqual(codes(rule('r', 'Chat, Break', 'Trigger::Atomic')), ['V001']);
    assert.deepEqual(codes(rule('r', 'Chat', 'Trigger::Cooled(0s)')), ['V001']);
    assert.deepEqual(codes(rule('r', 'Chat', 'Trigger::Repeated { .count = 0, .within = 1m, .group_by = GroupBy::Subject }')), ['V001']);
    const sequence = (steps) => 'Trigger::Sequence { .within = 1m, .group_by = GroupBy::Subject, .steps = { ' + steps + ' } }';
    const step = (event) => 'Step<' + event + '> { .guard = Guard::Always }';
    assert.deepEqual(codes(rule('r', 'Chat, Break', sequence(step('Chat')))), ['V002']);
    assert.deepEqual(codes(rule('r', 'Chat, Break', sequence(step('Break') + ', ' + step('Chat')))), ['V002']);
    assert.deepEqual(codes(rule('r', 'Chat, Break', sequence(step('Chat') + ', ' + step('Break'))) + 'automaton a { use r; }'), []);
});

test('an expansion stamps one layout per row; V016 on a repeated key', () => {
    const analysis = analyze(layoutUnit(['a', 'b']));
    assert.deepEqual(analysis.diagnostics.map(render), []);
    assert.deepEqual(analysis.evaluation.layouts.map((layout) => layout.value.fields[0].value), ['k_a', 'k_b']);
    assert.deepEqual(codes(layoutUnit(['a', 'a'])), ['V016']);
});

test('automata resolve to ordered rule lists', () => {
    const rules = rule('c1', 'Chat', 'Trigger::Atomic') + rule('c2', 'Chat', 'Trigger::Atomic') + rule('q', 'Quit', 'Trigger::Atomic');
    const analysis = analyze(rules + 'automaton a { use c1; use q; }\nautomaton b : a { override<Chat> use c2; }');
    assert.deepEqual(analysis.diagnostics.map(render), []);
    assert.deepEqual(analysis.evaluation.automata.get('a').map((r) => r.name), ['c1', 'q']);
    assert.deepEqual(analysis.evaluation.automata.get('b').map((r) => r.name), ['q', 'c2']);
});

test('V017, W001, W003: automaton membership', () => {
    const chat = rule('r', 'Chat', 'Trigger::Atomic');
    assert.deepEqual(codes(chat + 'automaton a { use r; use r; }'), ['V017']);
    assert.deepEqual(codes(chat + 'automaton a { }\nautomaton b : a { override<Chat> use r; }'), ['W001']);
    assert.deepEqual(analyze(chat).diagnostics.map(render), ["W003 1:12: rule 'r' is a member of no automaton and is never armed"]);
    assert.deepEqual(codes(chat, { origin: 'lib/common.alam' }), []);
});