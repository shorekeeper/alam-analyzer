'use strict';

// Exercises the parser: node shapes, the disambiguation rules, every syntax diagnostic code, recovery, and the units shipped with the plugin.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { Diagnostics, render } = require('../src/lang/diagnostics');
const { lex } = require('../src/lang/lexer');
const { parse, MAX_NESTING } = require('../src/lang/parser');

function parseSource(source) {
    const diagnostics = new Diagnostics();
    const tokens = lex(source, diagnostics);
    const declarations = parse(tokens, diagnostics);
    return { tokens, declarations, diagnostics: diagnostics.all() };
}

/** Returns the declarations of a source that must parse without diagnostics. */
function clean(source) {
    const result = parseSource(source);
    assert.deepEqual(result.diagnostics.map(render), []);
    return result.declarations;
}

function codes(source) {
    return parseSource(source).diagnostics.map((d) => d.code);
}

function init(source) {
    return clean(source)[0].init;
}

const RULE_BODY = ' { condition { trigger = Trigger::Atomic; guard = Guard::Always; } => verdict = (e) -> e; }';

test('select parses its branches and the fallback', () => {
    const select = init('const Int x = select { a > 1 => 1, a > 2 => 2, otherwise => 0 };');
    assert.equal(select.kind, 'Select');
    assert.equal(select.branches.length, 2);
    assert.equal(select.otherwise.kind, 'IntLit');
    assert.equal(init('const Int x = select { a => 1, otherwise => 0, };').kind, 'Select');
});

test('P019, P018, P014: malformed select', () => {
    assert.deepEqual(codes('const Int x = select { a => 1 };'), ['P019']);
    assert.deepEqual(codes('const Int x = select { otherwise => 0, a => 1 };'), ['P018']);
    assert.deepEqual(codes('const Int x = select { otherwise => 0 };'), ['P014']);
});

test('a binding block binds looser than every operator', () => {
    const where = init('const Bool x = a && b where { a = true, b = false, };');
    assert.equal(where.kind, 'Where');
    assert.equal(where.body.kind, 'Binary');
    assert.deepEqual(where.bindings.map((b) => b.name), ['a', 'b']);
});

test('P015, P016, P017: malformed binding block', () => {
    assert.deepEqual(codes('const Int x = a where { 1 = 2 };'), ['P015']);
    assert.deepEqual(codes('const Int x = a where { a = 1, a = 2 };'), ['P016']);
    assert.deepEqual(codes('const Int x = a where { };'), ['P017']);
});

test('a match arm accepts a guard and every pattern form', () => {
    const match = init('const Int x = match (n) { 1 where n > 0 => 1, 2..3 => 2, A::B => 3, _ => 0 };');
    assert.equal(match.kind, 'Match');
    assert.deepEqual(match.arms.map((arm) => arm.pattern.kind), ['IntPat', 'RangePat', 'PathPat', 'WildPat']);
    assert.notEqual(match.arms[0].guard, null);
    assert.equal(match.arms[1].guard, null);
    assert.equal(match.arms[1].pattern.hi, 3n);
});

test('P008: a pattern is required', () => {
    assert.deepEqual(codes('const Int x = match (n) { => 1 };'), ['P008']);
    assert.deepEqual(codes('const Int x = match (n) { 1.. => 1 };'), ['P008']);
});

test('modulo parses at multiplicative precedence', () => {
    const add = init('const Int x = 1 + 7 % 3;');
    assert.equal(add.op, 'ADD');
    assert.equal(add.right.op, 'MOD');
});

test('nodes carry their token range and attribution token', () => {
    const [declaration] = clean('const Int x = 1 + 2;');
    assert.deepEqual([declaration.first, declaration.last, declaration.nameAt], [0, 7, 2]);
    assert.deepEqual([declaration.init.first, declaration.init.last, declaration.init.at], [4, 6, 5]);
    const call = init('const Int x = f(1).g;');
    assert.equal(call.kind, 'Member');
    assert.equal(call.receiver.kind, 'Call');
    assert.equal(call.receiver.at, 5);
});

test('import declarations parse; P020 without a path', () => {
    assert.equal(clean('import "lib/common.alam";')[0].path, 'lib/common.alam');
    assert.deepEqual(codes('import common;'), ['P020']);
});

test('specialisation arguments: wildcard, range, fixed', () => {
    const [spec] = clean('template<> guard g<1d..7d, _, 3> = (e) -> true;');
    assert.equal(spec.kind, 'TemplateSpec');
    assert.deepEqual(spec.args.map((arg) => arg.kind), ['RangeSpec', 'AnySpec', 'GivenSpec']);
    assert.equal(spec.args[0].hi.millis, 604800000n);
});

test('a fused close angle and assignment is split', () => {
    assert.equal(clean('template<Int N> verdict v = (e) -> e; template<> verdict v<3>= (e) -> e;').length, 2);
});

test('the pending half of a split token does not outlive its declaration', () => {
    assert.deepEqual(codes('matrix<Row>= ; const Int x 5;'), ['P001', 'P001']);
});

test('P009 and P011: template header', () => {
    const result = parseSource('template<Int N> where { } guard g = (e) -> true;');
    assert.deepEqual(result.diagnostics.map((d) => d.code), ['P009']);
    assert.equal(result.declarations.length, 1);
    assert.deepEqual(codes('template<Int> guard g = (e) -> true;'), ['P011']);
});

test('a keyword is admitted as a field and member name', () => {
    const record = init('const Layout l = Layout { .rule = P.1.1, .guard = e.match };');
    assert.equal(record.kind, 'RecordLit');
    assert.deepEqual(record.fields.map((f) => f.name), ['rule', 'guard']);
    assert.equal(record.fields[1].value.name, 'match');
});

test('P010: a duplicate field is reported and the record survives', () => {
    const result = parseSource('const Layout l = Layout { .a = 1, .a = 2 };');
    assert.deepEqual(result.diagnostics.map(render), ["P010 1:35: duplicate field initializer '.a'"]);
    assert.equal(result.declarations.length, 1);
});

test('instantiation is told from comparison by what follows the closing angle', () => {
    assert.equal(init('const Bool x = a < b;').kind, 'Binary');
    assert.equal(init('const Bool x = e.score < LIMIT && ok;').op, 'AND');
    const call = init('const Int x = f<M::A, 1d>(e);');
    assert.equal(call.kind, 'Call');
    assert.equal(call.callee.kind, 'Instantiate');
    assert.equal(call.callee.args.length, 2);
    const step = init('const Int x = Step<Chat> { .guard = g };');
    assert.equal(step.kind, 'RecordLit');
    assert.equal(step.target.kind, 'Instantiate');
});

test('a lambda is told from a group by its head', () => {
    const lambda = init('const Int x = (a, b) -> a;');
    assert.equal(lambda.kind, 'Lambda');
    assert.deepEqual(lambda.params, ['a', 'b']);
    assert.deepEqual(init('const Int x = () -> 1;').params, []);
    assert.equal(init('const Int x = (a);').kind, 'NameRef');
    assert.deepEqual(codes('const Int x = (a, b + 1);'), ['P001']);
});

test('a fault in a lambda body is reported once', () => {
    assert.deepEqual(codes('const Int x = (e) -> ;'), ['P003']);
});

test('a brace opens a list or an anonymous record', () => {
    assert.equal(init('const Int[] x = { 1, 2, };').items.length, 2);
    assert.equal(init('const Int[] x = {};').kind, 'ListLit');
    const record = init('const Row x = { .where = 1 };');
    assert.equal(record.kind, 'RecordLit');
    assert.equal(record.target, null);
});

test('P003, P004, P006: expression faults', () => {
    assert.deepEqual(codes('const Int x = ;'), ['P003']);
    assert.deepEqual(codes('const Int x = _;'), ['P004']);
    assert.deepEqual(codes('const Int x = f()::a;'), ['P006']);
});

test('P001 names the expectation and covers the offending token', () => {
    const [d] = parseSource('const Int = 1;').diagnostics;
    assert.equal(render(d), "P001 1:11: expected constant name but found '='");
    assert.deepEqual([d.endLine, d.endColumn], [1, 12]);
    assert.equal(parseSource('const Int x = 1').diagnostics[0].message, "expected ';' after constant initializer but found end of input");
});

test('P002 and P007: declaration faults', () => {
    assert.deepEqual(codes('foo'), ['P002']);
    const result = parseSource('expand a;');
    assert.deepEqual(result.diagnostics.map((d) => d.code), ['P007']);
    assert.equal(result.declarations.length, 1);
});

test('a syntax error abandons one declaration only', () => {
    const result = parseSource('const Int a = ;\nconst Int b = 2;');
    assert.deepEqual(result.declarations.map((d) => d.name), ['b']);
});

test('exclusive marks the rule and stays an identifier elsewhere', () => {
    const [marked] = clean('rule<Chat, Break> r exclusive' + RULE_BODY);
    assert.equal(marked.exclusive, true);
    assert.deepEqual(marked.events, ['Chat', 'Break']);
    assert.equal(clean('rule<Chat> r' + RULE_BODY)[0].exclusive, false);
    assert.equal(clean('const Int exclusive = 1; const Int priority = exclusive;').length, 2);
});

test('automaton items and priority', () => {
    const [automaton] = clean('automaton a : b { use r; priority -3; override<Chat> use s; }');
    assert.equal(automaton.parent, 'b');
    assert.equal(automaton.priority, -3);
    assert.deepEqual(automaton.items.map((item) => item.kind + ' ' + item.rule), ['Use r', 'Override s']);
    assert.equal(clean('automaton a { use r; }')[0].priority, 0);
});

test('P021: invalid priority', () => {
    assert.deepEqual(codes('automaton a { priority 1; priority 2; }'), ['P021']);
    assert.deepEqual(codes('automaton a { priority high; }'), ['P021']);
    assert.deepEqual(codes('automaton a { priority 1000001; }'), ['P021']);
    assert.deepEqual(codes('automaton a { import r; }'), ['P001']);
});

test('A001: nesting beyond the bound is one diagnostic', () => {
    const nested = (depth) => 'const Int x = ' + '('.repeat(depth) + '1' + ')'.repeat(depth) + ';';
    assert.equal(clean(nested(MAX_NESTING - 50)).length, 1);
    assert.deepEqual(codes(nested(MAX_NESTING + 50)), ['A001']);
    assert.deepEqual(codes('const Int x = ' + '('.repeat(20000) + ';'), ['A001']);
});

// The units of the plugin lie beside the extension directory; a checkout that holds the extension alone has none, and the test is skipped.
const SAMPLE_DIRECTORIES = [
    path.join(__dirname, '..', '..', 'src', 'test', 'resources', 'alam'),
    path.join(__dirname, '..', '..', 'src', 'main', 'resources', 'alam'),
];
const samples = SAMPLE_DIRECTORIES.filter((directory) => fs.existsSync(directory)).flatMap((directory) =>
    fs.readdirSync(directory).filter((name) => name.endsWith('.alam')).map((name) => path.join(directory, name)));

test('the units shipped with the plugin parse without diagnostics', { skip: samples.length === 0 }, () => {
    for (const file of samples) {
        const result = parseSource(fs.readFileSync(file, 'utf8'));
        assert.deepEqual(result.diagnostics.map(render), [], file);
        assert.ok(result.declarations.length > 0, file);
    }
});