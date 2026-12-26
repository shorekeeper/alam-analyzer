'use strict';

// Exercises name resolution: the built-in world, declaration headers and their diagnostic codes, scopes of local names, units with imports, and the units shipped with the plugin.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const language = require('../src/language');
const { analyze } = require('../src/lang/analyze');
const builtins = require('../src/lang/builtins');
const { Diagnostics, render } = require('../src/lang/diagnostics');
const { lex } = require('../src/lang/lexer');
const { parse } = require('../src/lang/parser');

const codes = (source) => analyze(source).diagnostics.map((d) => d.code);
const rendered = (source) => analyze(source).diagnostics.map(render);
const SANCTION = 'Sanction { .target = e.subject, .layout = "", .cite = {}, .measure = Measure::WARN, .duration = Duration::Permanent, '
    + '.escalation = Escalation::None, .annotations = {}, .attribution = Attribution::System, .dry_run = DryRun::InheritSafety }';
const rule = (header, params = 'e') => header + ' { condition { trigger = Trigger::Atomic; guard = (' + params + ') -> true; } => verdict = ('
    + params + ') -> ' + SANCTION + '; }';

function initOf(source) {
    const diagnostics = new Diagnostics();
    const declarations = parse(lex(source, diagnostics), diagnostics);
    assert.deepEqual(diagnostics.all().map(render), []);
    return declarations[0].init;
}

test('the built-in world agrees with the vocabulary', () => {
    assert.deepEqual(builtins.eventNames(), [...language.EVENTS]);
    assert.deepEqual(builtins.functionNames().sort(), [...language.BUILTIN_FUNCTIONS].sort());
    assert.deepEqual(builtins.intrinsicNames().sort(), [...language.INTRINSICS].sort());
    for (const name of language.TYPE_NAMES) {
        assert.notEqual(builtins.typeNamed(name), null, name);
    }
    for (const root of language.SUM_ROOTS) {
        assert.equal(builtins.sumByRoot(root).name, root);
    }
    assert.equal(builtins.event(language.BASE_EVENT), null);
});

test('a grouped expression takes its parentheses into its range', () => {
    const product = initOf('const Int x = (a + 1) * 2;');
    assert.deepEqual([product.left.first, product.left.last, product.left.at], [4, 8, 6]);
    assert.deepEqual(initOf('const Int x = (M)::A;').segmentAts, [5, 8]);
});

test('a name is visible from its declaration onward', () => {
    assert.deepEqual(rendered('const Int a = 1; const Int a = 2;'), ["E014 1:18: duplicate definition of 'a'"]);
    assert.deepEqual(rendered('const Int a = b; const Int b = 1;'), ["E001 1:15: unknown name 'b'"]);
    assert.deepEqual(codes('const Int x = x;'), []);
});

test('E002 and E025: type references', () => {
    assert.deepEqual(rendered('const Foo x = 1;'), ["E002 1:7: unknown type 'Foo'"]);
    assert.deepEqual(rendered('const Int<Text> x = 1;'), ["E002 1:7: type 'Int' takes no arguments"]);
    assert.deepEqual(rendered('const Rule<Foo> x = 1;'), ['E025 1:12: Rule type arguments must be event names']);
    assert.deepEqual(rendered('matrix<Int> m { }'), ['E002 1:8: matrix schema must be a record schema, not Int']);
    assert.deepEqual(codes('const Rule<Chat, Break>[] x = {}; const Escalation e = Escalation::None; const Annotation[] xs = {};'), []);
});

test('a declaration whose header fails does not define its name', () => {
    assert.deepEqual(codes('const Foo x = 1; const Int y = x;'), ['E002', 'E001']);
    assert.deepEqual(codes(rule('rule<Chatt> r') + ' automaton a { use r; }'), ['E025', 'E022']);
    assert.deepEqual(codes('automaton a : zz { } automaton c : a { }'), ['E001', 'E001']);
});

test('E014: schema fields and schema names', () => {
    assert.deepEqual(rendered('schema S { Int a; Text a; }'), ["E014 1:19: duplicate field 'a' in schema 'S'"]);
    assert.deepEqual(rendered('schema Layout { Int a; }'), ["E014 1:1: schema name 'Layout' collides with a built-in type"]);
    assert.deepEqual(codes('schema Row { Text key; } matrix<Row> rows { row("k"); } const Row[] xs = rows;'), []);
});

test('E025: rule events', () => {
    assert.deepEqual(rendered(rule('rule<Chatt> r')), ["E025 1:1: unknown event type 'Chatt'"]);
    assert.deepEqual(codes(rule('rule<Chat, Break> r', 'e, b') + ' automaton a { use r; }'), ['V001']);
});

test('E028, E014, E001: template headers and specialisations', () => {
    assert.deepEqual(codes('template<Real R> guard g = (e) -> R > 0.5;'), ['E028']);
    assert.deepEqual(codes('template<Text[][] T> guard g = (e) -> true;'), ['E028']);
    assert.deepEqual(codes('template<Int N, Int N> guard g = (e) -> N > 0;'), ['E014']);
    assert.deepEqual(codes('template<Text[] TS, Annotation A, Rule R> guard g = (e) -> contains(TS, e.subject_name);'), []);
    assert.deepEqual(rendered('template<> guard g<1> = (e) -> true;'), ["E001 1:1: specialisation of unknown template 'g'"]);
});

test('a specialisation body sees the parameters; its arguments do not', () => {
    assert.deepEqual(codes('template<Int N> guard g = (e) -> N > 0; template<> guard g<1> = (e) -> N > 1;'), []);
    assert.deepEqual(codes('template<Int N> guard g = (e) -> N > 0; template<> guard g<N> = (e) -> N > 1;'), ['E001']);
});

test('E001, E022, E025: automaton headers and items', () => {
    assert.deepEqual(rendered('automaton a : b { }'), ["E001 1:1: unknown parent automaton 'b'"]);
    assert.deepEqual(rendered('automaton a { use x; }'), ["E022 1:15: 'x' does not name a rule"]);
    const mismatch = analyze(rule('rule<Chat> r') + ' automaton a { override<Break> use r; }').diagnostics;
    assert.deepEqual(mismatch.map((d) => d.code), ['E022']);
    assert.ok(mismatch[0].message.endsWith("is bound to event 'Chat' and cannot replace rules on 'Break'"));
    assert.deepEqual(codes(rule('rule<Chat> r') + ' automaton a { override<Nope> use r; }'), ['E025']);
    assert.deepEqual(codes(rule('rule<Chat> r') + ' automaton a { use r; } automaton b : a { override<Chat> use r; }'), []);
    assert.deepEqual(codes('automaton a { use a; }'), ['E022']);
});

test('E001: paths address the built-in sums', () => {
    assert.deepEqual(rendered('const Measure m = Measure::NOPE;'), ["E001 1:19: unknown path 'Measure::NOPE'"]);
    assert.deepEqual(codes('const Int x = A::B::C;'), ['E001']);
    assert.deepEqual(codes('const Annotation a = Annotation::Notify("staff");'), []);
    assert.deepEqual(codes('const Measure m = Measure::WARN; const Int x = match (m) { Measure::WARN => 1, _ => 0 };'), []);
});

test('a construction target is not an expression', () => {
    assert.deepEqual(codes('const Trigger t = Trigger::Bogus { .a = 1 };'), ['E006']);
    assert.deepEqual(codes('const Int x = Step<Chat> { .guard = Guard::Always };'), ['E003']);
    assert.deepEqual(codes('const Layout l = Layout { .key = "k" };'), ['E005']);
    assert.deepEqual(rendered('const Int x = Rule<Chat, Nope> { };'), ['E025 1:26: Rule arguments must be event names']);
});

test('intrinsics, built-in functions, and templates in expressions', () => {
    assert.deepEqual(codes('const Int n = length("abc"); const Int t = now();'), ['E007']);
    assert.deepEqual(codes('const Int length = 3; const Int n = length;'), []);
    assert.deepEqual(rendered('const Int n = nope(1);'), ["E001 1:15: unknown name 'nope'"]);
    assert.deepEqual(rendered('const Int x = f<1>(2);'), ["E001 1:15: unknown template 'f'"]);
});

test('lambda parameters and bindings are local', () => {
    assert.equal(rendered('const Int x = (a, a) -> a;')[0], "E014 1:15: duplicate lambda parameter 'a'");
    assert.deepEqual(codes('const Int[] xs = map({ 1 }, (x) -> x + y);'), ['E001']);
    assert.deepEqual(codes('const Int[] xs = map({ 1 }, (x) -> x); const Int y = x;'), ['E001']);
    assert.deepEqual(codes('const Int n = a where { a = b, b = 1 };'), ['E001']);
    assert.deepEqual(codes('const Int n = a + b where { a = 1, b = a + 1 };'), []);
    assert.deepEqual(codes('const Int a = 1; const Int n = a where { a = a + 1 };'), []);
    assert.deepEqual(codes('const Int n = a where { a = 1, a = 2 };'), ['P016', 'E014']);
});

test('a unit with an import withholds what an import may supply', () => {
    assert.deepEqual(codes('import "lib/a.alam"; const Foo x = bar; automaton a : b { use r; } template<> guard g<1> = (e) -> true;'), []);
    assert.deepEqual(codes('import "lib/a.alam"; const Measure m = Measure::NOPE;'), ['E001']);
    assert.deepEqual(codes('import "lib/a.alam"; ' + rule('rule<Nope> r')), ['E025']);
});

test('a long operator chain resolves without recursion', () => {
    assert.deepEqual(codes('const Int a = 1; const Int x = a' + ' + a'.repeat(20000) + ';'), ['A002']);
});

// The units of the plugin lie beside the extension directory; a checkout that holds the extension alone has none, and the test is skipped.
const SAMPLE_DIRECTORIES = [
    path.join(__dirname, '..', '..', 'src', 'test', 'resources', 'alam'),
    path.join(__dirname, '..', '..', 'src', 'main', 'resources', 'alam'),
];
const samples = SAMPLE_DIRECTORIES.filter((directory) => fs.existsSync(directory)).flatMap((directory) =>
    fs.readdirSync(directory).filter((name) => name.endsWith('.alam')).map((name) => path.join(directory, name)));

test('the units shipped with the plugin resolve without diagnostics', { skip: samples.length === 0 }, () => {
    for (const file of samples) {
        const analysis = analyze(fs.readFileSync(file, 'utf8'));
        assert.deepEqual(analysis.diagnostics.map(render), [], file);
        assert.ok(analysis.resolution.globals.length > 0, file);
    }
});