'use strict';

// Exercises imports: visibility of imported names, the import diagnostics, sources reached along several chains, and navigation, description, rename, and completion across sources.

const test = require('node:test');
const assert = require('node:assert/strict');

const { analyze } = require('../src/lang/analyze');
const { complete } = require('../src/lang/complete');
const { render } = require('../src/lang/diagnostics');
const { admissible } = require('../src/lang/imports');
const { inspect } = require('../src/lang/inspect');
const navigate = require('../src/lang/navigate');
const renaming = require('../src/lang/rename');

/** Builds a context over an in-memory definitions directory. */
function context(files, origin = 'main.alam') {
    return { origin, load: (path) => (Object.hasOwn(files, path) ? { text: files[path], file: '/defs/' + path } : null) };
}

const codes = (source, files) => analyze(source, context(files)).diagnostics.map((d) => d.code);

function at(source, needle, nth = 0) {
    let offset = -1;
    for (let i = 0; i <= nth; i++) {
        offset = source.indexOf(needle, offset + 1);
        assert.ok(offset >= 0, needle);
    }
    const before = source.slice(0, offset);
    return { line: before.split('\n').length, column: offset - before.lastIndexOf('\n') };
}

const SANCTION = 'Sanction { .target = e.subject, .layout = "", .cite = {}, .measure = Measure::WARN, .duration = Duration::Permanent, '
    + '.escalation = Escalation::None, .annotations = {}, .attribution = Attribution::System, .dry_run = DryRun::InheritSafety }';
const rule = (name, guard) => 'rule<Chat> ' + name + ' { condition { trigger = Trigger::Atomic; guard = ' + guard + '; } => verdict = (e) -> '
    + SANCTION + '; }\n';

const LIB = '// Base span.\nconst Duration BASE = 3h;\nschema Row { Text key; }\ntemplate<Int N> guard over = (e) -> N > 0;\n'
    + rule('lr', 'Guard::Always') + 'automaton lib_auto { use lr; }\n';
const FILES = { 'lib/common.alam': LIB };
const MAIN = 'import "lib/common.alam";\nconst Duration twice = BASE + BASE;\nconst Row r = { .key = "k" };\n'
    + rule('mr', '(e) -> over<1>(e)') + 'automaton a { use lr; use mr; }\n';

test('admissible paths are relative .alam paths inside the definitions directory', () => {
    for (const path of ['a.alam', 'lib/a.alam', 'lib\\a.alam']) {
        assert.equal(admissible(path), true, path);
    }
    for (const path of ['', 'a.txt', '/a.alam', '../a.alam', 'lib/../a.alam', './a.alam', 'c:a.alam', 'lib//a.alam']) {
        assert.equal(admissible(path), false, path);
    }
});

test('imported declarations are visible; automata are not armed through an import', () => {
    const analysis = analyze(MAIN, context(FILES));
    assert.deepEqual(analysis.diagnostics.map(render), ["W005 1:1: lib/common.alam: automaton 'lib_auto' is not armed through an import"]);
    assert.deepEqual(codes('import "lib/common.alam";\nautomaton b : lib_auto { }', FILES), ['W005', 'E001']);
});

test('a name is visible from its import onward', () => {
    assert.deepEqual(codes('const Duration d = BASE;\nimport "lib/common.alam";', FILES), ['E001', 'W005']);
});

test('I001, I002, I003: imports that do not link', () => {
    assert.deepEqual(codes('import "lib/none.alam"; const Int x = y;', {}), ['I001']);
    assert.deepEqual(codes('import "../x.alam";', {}), ['I003']);
    assert.deepEqual(codes('import "main.alam";', {}), ['I002']);
    const mutual = analyze('import "a.alam";', context({ 'a.alam': 'import "main.alam";' })).diagnostics;
    assert.deepEqual(mutual.map((d) => d.code), ['A003']);
    assert.ok(mutual[0].message.includes("I002 1:1: import cycle through 'main.alam'"));
});

test('A003: an imported source with errors is reported at the import', () => {
    const [d] = analyze('import "lib/bad.alam"; const Int x = y;', context({ 'lib/bad.alam': 'const Int z = ;' })).diagnostics;
    assert.equal(d.code, 'A003');
    assert.ok(d.message.startsWith("imported source 'lib/bad.alam' has 1 error(s); the first is P003 1:15:"));
});

test('a source reached along several imports is taken once', () => {
    const files = {
        'common.alam': 'const Int ONE = 1;',
        'a.alam': 'import "common.alam"; const Int TWO = ONE + 1;',
        'b.alam': 'import "common.alam"; const Int THREE = ONE + 2;',
    };
    assert.deepEqual(codes('import "a.alam"; import "b.alam"; import "a.alam"; const Int x = ONE + TWO + THREE;', files), []);
});

test('E014: an imported name collides with a declaration', () => {
    assert.deepEqual(codes('const Duration BASE = 1h;\nimport "lib/common.alam";', FILES), ['W005', 'E014']);
});

test('a loader that cannot tell yet leaves the import unlinked', () => {
    assert.deepEqual(analyze('import "lib/x.alam"; const Int x = y;', { origin: 'main.alam', load: () => undefined }).diagnostics, []);
    assert.deepEqual(analyze('import "../x.alam"; const Int x = y;').diagnostics, []);
});

test('an imported name leads to its source and is described from it', () => {
    const analysis = analyze(MAIN, context(FILES));
    const use = at(MAIN, 'BASE');
    assert.equal(navigate.definition(analysis, use.line, use.column), null);
    assert.deepEqual(navigate.origin(analysis, use.line, use.column),
        { file: '/defs/lib/common.alam', span: { line: 2, column: 16, endLine: 2, endColumn: 20 } });
    assert.deepEqual(inspect(analysis, use.line, use.column).symbol, {
        kind: 'constant', name: 'BASE', signature: 'const Duration BASE',
        definition: { line: 2, column: 16, endLine: 2, endColumn: 20 }, file: 'lib/common.alam', references: 2, documentation: 'Base span.',
    });
    assert.deepEqual(navigate.origin(analysis, 1, 10), { file: '/defs/lib/common.alam', span: { line: 1, column: 1, endLine: 1, endColumn: 1 } });
    assert.equal(navigate.origin(analysis, 2, 16), null);
    const field = at(MAIN, 'key');
    assert.equal(navigate.origin(analysis, field.line, field.column).file, '/defs/lib/common.alam');
});

test('an imported name is not renamed from its importer', () => {
    const analysis = analyze(MAIN, context(FILES));
    const use = at(MAIN, 'BASE');
    assert.deepEqual(renaming.prepare(analysis, use.line, use.column), { ok: false, reason: 'external', name: 'BASE' });
    const local = at(MAIN, 'twice');
    assert.equal(renaming.rename(analysis, local.line, local.column, 'doubled').ok, true);
});

test('completion proposes imported names', () => {
    const text = 'import "lib/common.alam";\nconst Duration d = ;';
    const found = complete(text, 2, 20, context(FILES));
    assert.deepEqual(found.find((item) => item.label === 'BASE'), { label: 'BASE', kind: 'constant', detail: 'const Duration BASE' });
    assert.equal(complete(text, 2, 20).some((item) => item.label === 'BASE'), false);
});