'use strict';

// Exercises the name-driven features: definition, references, highlights of occurrences and of construct frames, rename with its refusals, and the symbol description behind the hover.

const test = require('node:test');
const assert = require('node:assert/strict');

const { analyze } = require('../src/lang/analyze');
const { inspect } = require('../src/lang/inspect');
const navigate = require('../src/lang/navigate');
const renaming = require('../src/lang/rename');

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

function symbolOf(source, needle, nth = 0) {
    const position = at(source, needle, nth);
    return inspect(analyze(source), position.line, position.column).symbol;
}

const RULE_BODY = ' { condition { trigger = Trigger::Atomic; guard = Guard::Always; } => verdict = (e) -> e; }';
const LIMITS = 'const Int LIMIT = 5;\nconst Int twice = LIMIT + LIMIT;\n';

test('a use leads to its definition; a built-in has none', () => {
    const analysis = analyze(LIMITS);
    const use = at(LIMITS, 'LIMIT', 2);
    assert.deepEqual(navigate.definition(analysis, use.line, use.column), { line: 1, column: 11, endLine: 1, endColumn: 16 });
    assert.equal(navigate.definition(analysis, 1, 7), null);
    assert.equal(navigate.definition(analysis, 1, 19), null);
});

test('references list every occurrence, with or without the declaration', () => {
    const analysis = analyze(LIMITS);
    assert.equal(navigate.references(analysis, 1, 11, true).length, 3);
    assert.equal(navigate.references(analysis, 1, 11, false).length, 2);
    assert.equal(navigate.references(analysis, 1, 7, true).length, 2);
});

test('a caret behind a name and before the next token belongs to the name', () => {
    const analysis = analyze(LIMITS);
    assert.equal(navigate.references(analysis, 2, 24, true).length, 3);
    assert.equal(navigate.references(analyze('const Int n = length("a");'), 1, 21, true).length, 1);
});

test('occurrences are highlighted as one write and its reads', () => {
    assert.deepEqual(navigate.highlights(analyze(LIMITS), 2, 19).map((h) => h.kind), ['write', 'read', 'read']);
    assert.deepEqual(navigate.highlights(analyze(LIMITS), 1, 19), []);
});

test('a keyword highlights the frame of its construct', () => {
    const select = 'const Int x = select { a => 1, (b) => 2, otherwise => 0 };';
    const analysis = analyze(select);
    const fromKeyword = navigate.highlights(analysis, 1, at(select, 'select').column);
    assert.equal(fromKeyword.length, 5);
    assert.ok(fromKeyword.every((h) => h.kind === 'text'));
    assert.deepEqual(navigate.highlights(analysis, 1, at(select, '=>', 1).column), fromKeyword);

    const match = 'const Int y = match (n) { 1 where n > 0 => 1, _ => 0 };';
    assert.equal(navigate.highlights(analyze(match), 1, at(match, 'match').column).length, 4);

    const rule = 'rule<Chat> r exclusive' + RULE_BODY;
    assert.equal(navigate.highlights(analyze(rule), 1, at(rule, 'condition').column).length, 7);

    const automaton = 'rule<Chat> r' + RULE_BODY + '\nautomaton a { priority 1; use r; override<Chat> use r; }';
    assert.equal(navigate.highlights(analyze(automaton), 2, 1).length, 5);
});

test('composition resolves the composed transform', () => {
    const source = [
        'schema Row { Text key; }',
        'transform<Row -> Row> clamp = (r) -> r;',
        'transform<Row -> Row> lift = (r) -> r;',
        'matrix<Row> rows { row("k"); }',
        'expand lift.clamp(rows);',
    ].join('\n');
    const analysis = analyze(source);
    // Every name resolves; the expansion is rejected only for producing rows instead of layouts or rules.
    assert.deepEqual(analysis.diagnostics.map((d) => d.code), ['E023']);
    const use = at(source, 'clamp', 1);
    assert.deepEqual(navigate.definition(analysis, use.line, use.column), { line: 2, column: 23, endLine: 2, endColumn: 28 });
    // The schema occurs in its declaration, twice in each of the two transform headers, and once in the matrix header.
    assert.equal(navigate.references(analysis, 1, 8, true).length, 6);
});

const SCOPES = 'const Int OUTER = 1;\nconst Int[] xs = map({ 1 }, (inner) -> OUTER + inner);';

test('a rename edits every occurrence', () => {
    const analysis = analyze(SCOPES);
    const outer = at(SCOPES, 'OUTER');
    assert.deepEqual(renaming.prepare(analysis, outer.line, outer.column),
        { ok: true, span: { line: 1, column: 11, endLine: 1, endColumn: 16 }, name: 'OUTER' });
    const global = renaming.rename(analysis, outer.line, outer.column, 'BASE');
    assert.equal(global.ok, true);
    assert.deepEqual(global.edits.map((edit) => edit.text), ['BASE', 'BASE']);
    const inner = at(SCOPES, 'inner');
    assert.equal(renaming.rename(analysis, inner.line, inner.column, 'item').edits.length, 2);
    assert.deepEqual(renaming.rename(analysis, outer.line, outer.column, 'OUTER'), { ok: true, edits: [] });
});

test('a rename reaches the specialisations of a template', () => {
    const source = 'template<Int N> guard g = (e) -> N > 0;\ntemplate<> guard g<1> = (e) -> N > 1;';
    const analysis = analyze(source);
    const parameter = at(source, 'N');
    assert.equal(renaming.rename(analysis, parameter.line, parameter.column, 'M').edits.length, 3);
    const template = at(source, 'g =');
    assert.equal(renaming.rename(analysis, template.line, template.column, 'h').edits.length, 2);
});

test('a rename that changes meaning is refused', () => {
    const analysis = analyze(SCOPES);
    const outer = at(SCOPES, 'OUTER');
    const inner = at(SCOPES, 'inner');
    const reason = (position, name) => renaming.rename(analysis, position.line, position.column, name).reason;
    assert.equal(reason(outer, 'inner'), 'conflict');
    assert.equal(reason(inner, 'OUTER'), 'conflict');
    assert.equal(reason(outer, 'xs'), 'conflict');
    for (const name of ['select', '_', '1x', '', 'a b']) {
        assert.equal(reason(outer, name), 'invalid-name', name);
    }
    assert.equal(reason(at(SCOPES, 'Int'), 'Whole'), 'builtin');
    assert.equal(reason(at(SCOPES, '1'), 'one'), 'no-name');
    assert.equal(renaming.prepare(analysis, 1, 7).reason, 'builtin');
});

test('a declared symbol is described with its signature, definition, and reference count', () => {
    assert.deepEqual(symbolOf(LIMITS, 'LIMIT', 1), {
        kind: 'constant', name: 'LIMIT', signature: 'const Int LIMIT',
        definition: { line: 1, column: 11, endLine: 1, endColumn: 16 }, file: null, references: 2, documentation: null,
    });
    assert.equal(symbolOf(LIMITS, '5'), null);
});

test('signatures quote the declaration', () => {
    assert.equal(symbolOf('schema Row { Text key; Int n; }', 'Row').signature, 'schema Row {\n    Text key;\n    Int n;\n}');
    const template = 'template<Int N> where { N >= 0; } guard g = (e) -> true;\ntemplate<> guard g<1..5> = (e) -> false;';
    assert.equal(symbolOf(template, 'g =').signature, 'template<Int N>\nwhere { N >= 0; }\nguard g\ntemplate<> guard g<1..5>');
    assert.equal(symbolOf(template, 'N').signature, 'Int N  // parameter of template g');
    assert.equal(symbolOf('rule<Chat, Break> r exclusive' + RULE_BODY, 'r exclusive').signature, 'rule<Chat, Break> r exclusive');
    const binding = symbolOf('const Int n = total where { total = 1 + 2 };', 'total');
    assert.deepEqual([binding.kind, binding.signature], ['binding', 'total: Int = 1 + 2']);
});

test('built-in symbols are described from the built-in world', () => {
    const concat = symbolOf('const Text t = concat("a", "b");', 'concat');
    assert.deepEqual([concat.kind, concat.signature, concat.definition, concat.references], ['intrinsic', 'concat(Text, Text) -> Text', null, 1]);
    assert.equal(symbolOf('const Annotation a = Annotation::Notify("staff");', 'Notify').signature, 'Annotation::Notify(channel: Text)');
    assert.equal(symbolOf('rule<Chat> r' + RULE_BODY, 'Chat').signature,
        'Chat { subject: Account, subject_name: Text, message: Text, length: Int }');
    assert.equal(symbolOf('const Int n = now();', 'now').signature, 'now() -> Int  // effect QUERY');
    const sum = symbolOf('const Attribution a = Attribution::System;', 'Attribution', 1);
    assert.deepEqual([sum.kind, sum.signature, sum.references], ['sum', 'Attribution\n    = System\n    | Staff(name: Text)', 2]);
    assert.equal(symbolOf('rule<Chat> r' + RULE_BODY, 'Always').signature, 'Guard::Always: (Event) -> Bool');
});

test('the comment lines directly above a declaration document it', () => {
    const doc = (source) => symbolOf(source, 'LIMIT').documentation;
    assert.equal(doc('// The limit.\n// Second line.\nconst Int LIMIT = 5;'), 'The limit.\nSecond line.');
    assert.equal(doc('const Int a = 1;\r\n// Doc.\r\nconst Int LIMIT = 5;'), 'Doc.');
    assert.equal(doc('// Detached.\n\nconst Int LIMIT = 5;'), null);
    assert.equal(doc('const Int a = 1; // trailing\nconst Int LIMIT = 5;'), null);
    assert.equal(doc('/* block */ const Int LIMIT = 5;'), null);
});