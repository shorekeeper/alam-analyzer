'use strict';

// Exercises completion: members, field initializers, paths, the positions of declarations, events, and types, local and global names in expressions, the positions that propose nothing, and the snippets.

const test = require('node:test');
const assert = require('node:assert/strict');

const { analyze } = require('../src/lang/analyze');
const { complete } = require('../src/lang/complete');
const { render } = require('../src/lang/diagnostics');

/** Requests completion at the '|' of a source; the marker is removed first. */
function request(marked) {
    const offset = marked.indexOf('|');
    const text = marked.slice(0, offset) + marked.slice(offset + 1);
    const before = text.slice(0, offset);
    return complete(text, before.split('\n').length, offset - before.lastIndexOf('\n'));
}

const labels = (marked) => request(marked).map((item) => item.label);
const named = (marked, label) => request(marked).find((item) => item.label === label);

const ROW = 'schema Row { Text key; Int n; }\n';
const RULE = 'rule<Chat> r { condition { trigger = Trigger::Atomic; guard = Guard::Always; } => verdict = (e) -> e; }\n';
const EVENTS = ['Chat', 'Break', 'Login', 'Evasion', 'Command', 'Place', 'Death', 'Kill', 'Quit', 'Sign', 'Anvil', 'Book'];

test('a member is completed from the type of its receiver', () => {
    assert.deepEqual(labels(ROW + 'transform<Row -> Row> same = (r) -> r with { .key = r.| };'), ['key', 'n']);
    assert.deepEqual(labels(ROW + 'transform<Row -> Row> same = (r) -> r with { .key = r.ke| };'), ['key', 'n']);
    assert.deepEqual(labels('rule<Chat> r { condition { trigger = Trigger::Atomic; guard = (e) -> e.| == "x"; } => verdict = (e) -> e; }'),
        ['subject', 'subject_name', 'message', 'length']);
    assert.deepEqual(named(ROW + 'transform<Row -> Row> same = (r) -> r with { .key = r.| };', 'n'), { label: 'n', kind: 'field', detail: 'Int' });
    assert.deepEqual(labels('const Int n = 1;\nconst Int m = n.|;'), []);
});

test('a composition is completed with the transforms declared before it', () => {
    const source = 'schema Row { Text key; }\ntransform<Row -> Row> a = (r) -> r;\ntransform<Row -> Row> b = (r) -> r;\nmatrix<Row> rows { }\n';
    assert.deepEqual(labels(source + 'expand b.|(rows);'), ['a', 'b']);
});

test('a field initializer is completed with the fields not supplied yet', () => {
    assert.deepEqual(labels('const Trigger t = Trigger::Repeated { .count = 3, .| };'), ['within', 'group_by']);
    assert.deepEqual(labels('const Layout l = Layout { .key = "k", .| };'), ['rule', 'reason', 'measure', 'duration', 'escalation', 'annotations']);
    assert.deepEqual(labels(ROW + 'const Row r = { .| };'), ['key', 'n']);
    assert.deepEqual(labels(ROW + 'transform<Row -> Row> f = (r) -> r with { .| };'), ['key', 'n']);
    assert.deepEqual(labels(ROW + 'const Row r = Row { .|\n .n = 1 };'), ['key']);
    assert.deepEqual(labels('const Int x = Step<Chat> { .| };'), ['guard']);
});

test('a path is completed with the constructors of its root', () => {
    assert.deepEqual(labels('const Measure m = Measure::|;'), ['WARN', 'CENSURE', 'MUTE', 'KICK', 'QUARANTINE', 'SUSPENSION', 'CUSTODY']);
    assert.deepEqual(labels('const Int x = Guard::|;'), ['Always']);
    assert.deepEqual(named('const Annotation a = Annotation::|;', 'Notify'),
        { label: 'Notify', kind: 'constructor', detail: 'Annotation::Notify(channel: Text)' });
    assert.deepEqual(labels('const Int x = Nope::|;'), []);
});

test('automaton positions name rules, parents, and items', () => {
    assert.deepEqual(labels(RULE + 'automaton a { use |; }'), ['r']);
    assert.deepEqual(labels('automaton a { }\nautomaton b : | { }'), ['a']);
    assert.deepEqual(labels('automaton a { | }'), ['use', 'override', 'priority']);
    assert.deepEqual(labels(RULE + 'automaton a { use r; | }'), ['use', 'override', 'priority']);
    assert.deepEqual(labels('automaton a { override<|> use r; }'), EVENTS);
});

test('event lists are completed with the event catalogue', () => {
    assert.deepEqual(labels('rule<|> r'), EVENTS);
    assert.deepEqual(labels('rule<Chat, |'), EVENTS);
    assert.deepEqual(labels('const Int x = Step<|'), EVENTS);
});

test('type positions are completed with types and the schemas declared before', () => {
    const types = labels(ROW + 'const | x = 1;\nschema Later { Int n; }');
    for (const expected of ['Int', 'Text', 'Duration', 'Measure', 'Escalation', 'Row']) {
        assert.ok(types.includes(expected), expected);
    }
    assert.equal(types.includes('Later'), false);
    assert.equal(types.filter((label) => label === 'Measure').length, 1);
    assert.ok(labels('schema S { | }').includes('Text'));
    assert.ok(labels('template<|').includes('Annotation'));
    assert.ok(labels(ROW + 'transform<Row -> |').includes('Row'));
});

test('the top level is completed with declarations and their skeletons', () => {
    for (const source of ['|', 'const Int a = 1;\n|', RULE + '|']) {
        const top = labels(source);
        for (const expected of ['import', 'const', 'schema', 'matrix', 'transform', 'expand', 'template', 'rule', 'automaton', 'rule { }']) {
            assert.ok(top.includes(expected), expected);
        }
        assert.equal(top.includes('select'), false);
    }
    assert.equal(named('|', 'rule').production, 'rule-decl');
});

test('declaration bodies are completed with their clauses', () => {
    assert.deepEqual(labels('schema Row { Text key; }\nmatrix<Row> rows { | }'), ['row']);
    assert.deepEqual(labels('rule<Chat> r { | }'), ['condition']);
    assert.deepEqual(labels('rule<Chat> r exclusive { condition { | } }'), ['trigger']);
    assert.deepEqual(labels('rule<Chat> r { condition { trigger = Trigger::Atomic; | } }'), ['guard']);
    assert.deepEqual(labels('template<Int N> |'), ['where', 'verdict', 'guard']);
    assert.deepEqual(labels('template<Int N> guard g = (e) -> true;\ntemplate<> |'), ['verdict', 'guard']);
});

test('an expression is completed with the names in scope', () => {
    const source = 'const Int LIMIT = 5;\nconst Int x = base + | where { base = 2 };\nconst Int later = 1;';
    const found = labels(source);
    for (const expected of ['base', 'LIMIT', 'concat', 'precedent', 'Measure', 'Sanction', 'select', 'Sanction { }']) {
        assert.ok(found.includes(expected), expected);
    }
    assert.equal(found.includes('later'), false);
    assert.equal(found.includes('otherwise'), false);
    assert.equal(found[0], 'base');
    assert.deepEqual(named(source, 'base'), { label: 'base', kind: 'binding', detail: 'Int' });
    assert.deepEqual(named(source, 'LIMIT'), { label: 'LIMIT', kind: 'constant', detail: 'const Int LIMIT' });
});

test('local names follow the scopes of lambdas, bindings, and templates', () => {
    assert.deepEqual(named('const Int[] xs = map({ 1 }, (item) -> | * 2);', 'item'), { label: 'item', kind: 'parameter', detail: 'Int' });
    const bindings = labels('const Int x = b where { a = 1, b = | + 1 };');
    assert.ok(bindings.includes('a'));
    assert.equal(bindings.includes('b'), false);
    const template = 'template<Int N> guard g = (e) -> | > 0;';
    assert.deepEqual(named(template, 'N'), { label: 'N', kind: 'template-parameter', detail: 'Int' });
    assert.deepEqual(named(template, 'e'), { label: 'e', kind: 'parameter', detail: 'Event' });
    assert.equal(labels(template)[0], 'e');
});

test('a declaration shadows a built-in name of the same spelling', () => {
    const found = request('const Int length = 3;\nconst Int n = |;').filter((item) => item.label === 'length');
    assert.deepEqual(found.map((item) => item.kind), ['constant']);
});

test('the fallback of a select is proposed where a branch may start', () => {
    assert.ok(labels('const Int x = select { true => 1, | };').includes('otherwise'));
    assert.ok(labels('const Int x = select { | };').includes('otherwise'));
    assert.equal(labels('const Int x = select { true => | };').includes('otherwise'), false);
});

test('comments, literals, and new names propose nothing', () => {
    assert.deepEqual(labels('// a |'), []);
    assert.deepEqual(labels('/* a | */ const Int x = 1;'), []);
    assert.deepEqual(labels('const Text t = "a |";'), []);
    assert.deepEqual(labels('const Int x = 12|;'), []);
    assert.deepEqual(labels('const Duration d = 3h|;'), []);
    assert.deepEqual(labels('const Int |'), []);
    assert.deepEqual(labels('schema |'), []);
    assert.deepEqual(labels('rule<Chat> |'), []);
    assert.deepEqual(labels('const Int x = 1 |'), []);
});

/** Expands a snippet the way the editor does when every placeholder keeps its default. */
function expand(snippet) {
    // A choice keeps its first option, a placeholder its default.
    return snippet.replace(/\$\{\d+\|([^,|]*)[^}]*\}/g, '$1')
        .replace(/\$\{\d+(?::((?:\\.|[^}\\])*))?\}/g, (whole, body) => (body ?? '').replace(/\\(.)/g, '$1'));
}

test('the record skeleton lists every field with aligned assignments', () => {
    const sanction = named('const Int x = |;', 'Sanction { }');
    assert.equal(sanction.kind, 'snippet');
    assert.ok(sanction.snippet.startsWith('Sanction {\n\t.target      = ${1:e.subject},\n\t.layout      = ${2:""},\n\t.cite        = ${3:{\\}},'));
    assert.ok(sanction.snippet.endsWith('\t.dry_run     = ${9|DryRun::InheritSafety,DryRun::Forced|},\n}'));
    assert.ok(sanction.snippet.includes('\t.measure     = ${4|Measure::WARN,Measure::CENSURE,Measure::MUTE,Measure::KICK,Measure::QUARANTINE,'
        + 'Measure::SUSPENSION,Measure::CUSTODY|},'));
    assert.equal(expand('${4|a::b,c|} ${5:d}'), 'a::b d');
    assert.equal(expand('${1:a} ${2} ${3:{\\}}'), 'a  {}');
});

test('the rule skeleton is a well-typed rule as inserted', () => {
    const skeleton = named('|', 'rule { }');
    assert.equal(skeleton.production, 'rule-decl');
    const analysis = analyze(expand(skeleton.snippet));
    // The inserted rule is well formed; the one remark is that no automaton arms it yet.
    assert.deepEqual(analysis.diagnostics.map((d) => d.code), ['W003']);
    assert.deepEqual(analysis.resolution.globals.map((g) => g.kind + ' ' + g.name), ['rule name']);
    assert.deepEqual(analyze(expand(named('|', 'automaton { }').snippet)).diagnostics.map((d) => d.code), ['E022']);
});