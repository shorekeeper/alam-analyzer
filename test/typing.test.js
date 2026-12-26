'use strict';

// Exercises the type-driven features: expression types and field symbols behind the hover, field navigation and rename, inline annotations, and signature help.

const test = require('node:test');
const assert = require('node:assert/strict');

const { analyze } = require('../src/lang/analyze');
const { inlay } = require('../src/lang/hints');
const { inspect } = require('../src/lang/inspect');
const navigate = require('../src/lang/navigate');
const renaming = require('../src/lang/rename');
const { signatureAt } = require('../src/lang/signature');

/** Returns the one-based position of the nth occurrence of a text in a source. */
function at(source, needle, nth = 0) {
    let offset = -1;
    for (let i = 0; i <= nth; i++) {
        offset = source.indexOf(needle, offset + 1);
        assert.ok(offset >= 0, needle);
    }
    const before = source.slice(0, offset);
    return { line: before.split('\n').length, column: offset - before.lastIndexOf('\n') };
}

/** Returns the signatures at the end of a source, where the caret stands while the source is typed. */
function typed(source) {
    const lines = source.split('\n');
    return signatureAt(analyze(source), lines.length, lines[lines.length - 1].length + 1);
}

const FIELDS = 'schema Row { Text key; }\ntransform<Row -> Row> same = (r) -> r with { .key = r.key };';
const GUARDED = 'rule<Chat> r { condition { trigger = Trigger::Atomic; guard = (e) -> e.subject_name == "x"; } => verdict = (e) -> e; }';

test('the type of the innermost expression is described', () => {
    const analysis = analyze('const Int x = 1 + 2;');
    assert.equal(inspect(analysis, 1, 17).type, 'Int');
    assert.equal(inspect(analysis, 1, 15).type, 'Int');
    assert.equal(inspect(analysis, 1, 1).type, null);
    const use = at(FIELDS, 'r with');
    assert.equal(inspect(analyze(FIELDS), use.line, use.column).type, 'Row');
});

test('a local name is described with its type', () => {
    const source = 'const Int[] xs = map({ 1 }, (x) -> x + 1);';
    const parameter = at(source, 'x)');
    assert.equal(inspect(analyze(source), parameter.line, parameter.column).symbol.signature, 'x: Int  // lambda parameter');
    const event = at(GUARDED, 'e)');
    assert.equal(inspect(analyze(GUARDED), event.line, event.column).symbol.signature, 'e: Chat  // lambda parameter');
});

test('a schema field leads to its definition and lists its uses', () => {
    const analysis = analyze(FIELDS);
    assert.deepEqual(analysis.diagnostics, []);
    const use = at(FIELDS, 'key', 2);
    assert.deepEqual(navigate.definition(analysis, use.line, use.column), { line: 1, column: 19, endLine: 1, endColumn: 22 });
    assert.equal(navigate.references(analysis, 1, 19, true).length, 3);
    const symbol = inspect(analysis, use.line, use.column).symbol;
    assert.deepEqual([symbol.kind, symbol.signature, symbol.references], ['field', 'Row.key: Text', 2]);
});

test('a built-in field is described and has no definition', () => {
    const analysis = analyze(GUARDED);
    const use = at(GUARDED, 'subject_name');
    const symbol = inspect(analysis, use.line, use.column).symbol;
    assert.deepEqual([symbol.kind, symbol.signature, symbol.definition], ['field', 'Chat.subject_name: Text', null]);
    assert.equal(renaming.prepare(analysis, use.line, use.column).reason, 'builtin');
    const every = 'const Trigger t = Trigger::Cooled { .every = 30s };';
    assert.equal(inspect(analyze(every), 1, at(every, 'every').column).symbol.signature, 'Trigger::Cooled.every: Duration');
});

test('a schema field is renamed with every use', () => {
    const result = renaming.rename(analyze(FIELDS), 1, 19, 'id');
    assert.equal(result.ok, true);
    assert.equal(result.edits.length, 3);
});

test('a rename is refused while faults can hide uses', () => {
    const broken = 'const Int LIMIT = 5;\nconst Int x = ;';
    assert.deepEqual(renaming.prepare(analyze(broken), 1, 11), { ok: false, reason: 'incomplete', name: 'LIMIT' });
    assert.equal(renaming.rename(analyze(broken), 1, 11, 'BOUND').reason, 'incomplete');
    const unchecked = FIELDS + '\nconst Int y = 1 + "a";';
    assert.equal(renaming.rename(analyze(unchecked), 1, 19, 'id').reason, 'incomplete');
    assert.equal(renaming.rename(analyze(unchecked), 1, 8, 'Line').ok, true);
});

test('lambda parameters and bindings are annotated with their types', () => {
    assert.deepEqual(inlay(analyze('const Int n = total where { total = 1 + 2 };')),
        [{ line: 1, column: 34, label: ': Int', kind: 'type' }, { line: 1, column: 44, label: '= 3', kind: 'value' }]);
    assert.deepEqual(inlay(analyze('const Int[] xs = map({ 1 }, (x) -> x);')), [{ line: 1, column: 31, label: ': Int', kind: 'type' }]);
    assert.deepEqual(inlay(analyze(GUARDED)).map((hint) => hint.label), [': Chat', ': Chat']);
});

test('matrix cells are annotated with their fields', () => {
    assert.deepEqual(inlay(analyze('schema Row { Text key; }\nmatrix<Row> rows { row("k"); }')), [{ line: 2, column: 24, label: 'key:', kind: 'parameter' }]);
    assert.deepEqual(inlay(analyze('schema Row { Text key; }\nmatrix<Row> rows { row("k", 1); }')), []);
});

test('an intrinsic shows its signatures and the argument in hand', () => {
    assert.deepEqual(typed('const Text t = concat("a", '), {
        signatures: [{ label: 'concat(Text, Text) -> Text', parameters: [[7, 11], [13, 17]] }], activeSignature: 0, activeParameter: 1,
    });
    const any = typed('const Bool b = any(xs, ');
    assert.deepEqual(any.signatures[0].parameters, [[4, 7], [9, 20]]);
    assert.equal(typed('const Int n = length(').signatures.length, 2);
});

test('constructors, built-in functions, and transforms show their parameters', () => {
    assert.deepEqual(typed('const Annotation a = Annotation::Notify(').signatures,
        [{ label: 'Annotation::Notify(channel: Text)', parameters: [[19, 32]] }]);
    assert.equal(typed('const Int n = precedent(e.subject, ').signatures[0].label, 'precedent(Account, Rule) -> Int');
    assert.equal(typed('schema Row { Text key; }\ntransform<Row -> Row> same = (r) -> r;\nconst Row x = same(').signatures[0].label, 'same(Row) -> Row');
});

test('a template shows its parameters and the application of its instance', () => {
    const template = 'template<Int N, Text S> guard g = (e) -> true;\n';
    assert.deepEqual(typed(template + 'const Bool x = g<1, '), {
        signatures: [{ label: 'g<Int N, Text S>', parameters: [[2, 7], [9, 15]] }], activeSignature: 0, activeParameter: 1,
    });
    assert.deepEqual(typed(template + 'const Bool x = g<1, "a">(').signatures, [{ label: 'g<...>(Event) -> Bool', parameters: [[7, 12]] }]);
});

test('separators of a closed instantiation do not count', () => {
    const found = typed('template<Int N, Int M> guard g = (e) -> true;\nconst Bool x = contains(g<1, 2>, ');
    assert.equal(found.signatures.length, 2);
    assert.equal(found.activeParameter, 1);
});

test('a matrix row shows the fields of its schema', () => {
    assert.deepEqual(typed('schema Row { Text key; Int n; }\nmatrix<Row> rows { row("k", '), {
        signatures: [{ label: 'row(key: Text, n: Int)', parameters: [[4, 13], [15, 21]] }], activeSignature: 0, activeParameter: 1,
    });
});

test('a position outside an application has no signature', () => {
    assert.equal(typed('const Int x = 1 + '), null);
    assert.equal(typed('const Int x = (1 + '), null);
    assert.equal(typed('const Int x = nope('), null);
    assert.equal(typed('const Int[] xs = { 1, '), null);
});