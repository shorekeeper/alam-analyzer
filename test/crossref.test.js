'use strict';

// Exercises references and rename across units: identities of imported and declared names, occurrences in every unit, the refusals of a rename, and the symbol listing of a source.

const test = require('node:test');
const assert = require('node:assert/strict');

const crossref = require('../src/lang/crossref');
const renaming = require('../src/lang/rename');
const { declared } = require('../src/lang/symbols');

const LIB = 'const Int ONE = 1;\nschema Row { Text key; }\ntemplate<Int N> guard g = (e) -> N > 0;\n';
const MAIN = 'import "lib/common.alam";\nconst Int two = ONE + ONE;\nconst Row r = { .key = "k" };\n';
const OTHER = 'import "lib/common.alam";\nconst Int three = ONE + 2;\n';
const ALONE = 'const Int ONE = 5;\nconst Int x = ONE;\n';

const SOURCES = [
    { file: '/d/alone.alam', origin: 'alone.alam', text: ALONE },
    { file: '/d/lib/common.alam', origin: 'lib/common.alam', text: LIB },
    { file: '/d/main.alam', origin: 'main.alam', text: MAIN },
    { file: '/d/other.alam', origin: 'other.alam', text: OTHER },
];

const units = crossref.analyzeAll(SOURCES);
const shown = (found) => found.map((hit) => hit.file.slice(3) + ' ' + hit.span.line + ':' + hit.span.column);

function offsetOf(text, line, column) {
    let offset = 0;
    for (let n = 1; n < line; n++) {
        offset = text.indexOf('\n', offset) + 1;
    }
    return offset + column - 1;
}

/** Applies the edits of a rename to the sources and analyses the result. */
function applied(edits) {
    return crossref.analyzeAll(SOURCES.map((source) => {
        let text = source.text;
        const own = edits.filter((edit) => edit.file === source.file)
            .map((edit) => ({ from: offsetOf(text, edit.span.line, edit.span.column), to: offsetOf(text, edit.span.endLine, edit.span.endColumn), text: edit.text }))
            .sort((a, b) => b.from - a.from);
        for (const edit of own) {
            text = text.slice(0, edit.from) + edit.text + text.slice(edit.to);
        }
        return { ...source, text };
    }));
}

test('the units analyse together without diagnostics', () => {
    for (const unit of units) {
        assert.deepEqual(unit.analysis.diagnostics, [], unit.origin);
    }
});

test('references of an imported name are found in every unit that sees it', () => {
    const all = ['lib/common.alam 1:11', 'main.alam 2:17', 'main.alam 2:23', 'other.alam 2:19'];
    assert.deepEqual(shown(crossref.references(units, '/d/main.alam', 2, 17, true)), all);
    assert.deepEqual(shown(crossref.references(units, '/d/lib/common.alam', 1, 11, true)), all);
    assert.deepEqual(shown(crossref.references(units, '/d/main.alam', 2, 17, false)), all.slice(1));
    // A declaration of the same spelling in a unit that imports nothing is another thing.
    assert.deepEqual(shown(crossref.references(units, '/d/alone.alam', 1, 11, true)), ['alone.alam 1:11', 'alone.alam 2:15']);
});

test('a field of an imported schema is one thing in both units', () => {
    assert.deepEqual(shown(crossref.references(units, '/d/main.alam', 3, 18, true)), ['lib/common.alam 2:19', 'main.alam 3:18']);
});

test('a position without an identity across units is left to its own unit', () => {
    assert.equal(crossref.references(units, '/d/main.alam', 1, 1, true), null);
    assert.equal(crossref.rename(units, '/d/main.alam', 1, 1, 'x'), null);
    assert.equal(crossref.references(units, '/d/absent.alam', 1, 1, true), null);
    assert.equal(crossref.sharedName(units[2].analysis, 2, 17), 'ONE');
    assert.equal(crossref.sharedName(units[2].analysis, 1, 1), null);
});

test('an imported name is prepared for rename where the single unit refuses', () => {
    const analysis = units[2].analysis;
    assert.equal(renaming.prepare(analysis, 2, 17).reason, 'external');
    assert.deepEqual(crossref.prepare(analysis, 2, 17), { ok: true, span: { line: 2, column: 17, endLine: 2, endColumn: 20 }, name: 'ONE' });
    assert.equal(crossref.prepare(analysis, 1, 1).ok, false);
});

test('a rename edits the declaration and every importer', () => {
    const result = crossref.rename(units, '/d/other.alam', 2, 19, 'UNIT');
    assert.equal(result.ok, true);
    assert.deepEqual(result.edits.map((edit) => edit.file.slice(3)), ['lib/common.alam', 'main.alam', 'main.alam', 'other.alam']);
    const after = applied(result.edits);
    for (const unit of after) {
        assert.deepEqual(unit.analysis.diagnostics, [], unit.origin);
    }
    assert.ok(after[1].text.startsWith('const Int UNIT = 1;'));
    assert.ok(after[2].text.includes('const Int two = UNIT + UNIT;'));
    assert.equal(after[0].text, ALONE);
});

test('a field is renamed in the schema and in its uses', () => {
    const result = crossref.rename(units, '/d/lib/common.alam', 2, 19, 'id');
    assert.equal(result.ok, true);
    assert.deepEqual(result.edits.map((edit) => edit.file.slice(3)), ['lib/common.alam', 'main.alam']);
    const after = applied(result.edits);
    assert.ok(after[2].text.includes('{ .id = "k" }'));
    assert.deepEqual(after[2].analysis.diagnostics, []);
});

test('a rename that changes meaning in any unit is refused', () => {
    const reason = (name) => crossref.rename(units, '/d/lib/common.alam', 1, 11, name).reason;
    assert.equal(reason('two'), 'conflict');
    assert.equal(reason('three'), 'conflict');
    assert.equal(reason('select'), 'invalid-name');
    // A unit that does not import the source is not concerned by its names.
    assert.equal(crossref.rename(units, '/d/lib/common.alam', 1, 11, 'x').ok, true);
    assert.deepEqual(crossref.rename(units, '/d/lib/common.alam', 1, 11, 'ONE'), { ok: true, edits: [] });
    assert.equal(crossref.rename(units, '/d/main.alam', 2, 11, 'ONE').reason, 'conflict');
    assert.equal(crossref.rename(units, '/d/main.alam', 2, 11, 'dos').edits.length, 1);
});

test('a rename is refused while faults of an importer can hide uses', () => {
    const broken = crossref.analyzeAll([...SOURCES, { file: '/d/broken.alam', origin: 'broken.alam', text: 'import "lib/common.alam";\nconst Int y = ;\n' }]);
    assert.deepEqual(crossref.rename(broken, '/d/lib/common.alam', 1, 11, 'UNIT'), { ok: false, reason: 'incomplete', name: 'ONE' });
    // A faulty unit that does not import the source does not stand in the way.
    const apart = crossref.analyzeAll([...SOURCES, { file: '/d/apart.alam', origin: 'apart.alam', text: 'const Int y = ;\n' }]);
    assert.equal(crossref.rename(apart, '/d/lib/common.alam', 1, 11, 'UNIT').ok, true);
});

test('import paths are matched without regard to case when asked', () => {
    const sources = [
        { file: '/d/Lib/A.alam', origin: 'Lib/A.alam', text: 'const Int ONE = 1;\n' },
        { file: '/d/m.alam', origin: 'm.alam', text: 'import "lib/a.alam";\nconst Int two = ONE;\n' },
    ];
    // An import that does not link leaves the unit open, so the name it may have supplied is not reported.
    assert.deepEqual(crossref.analyzeAll(sources)[1].analysis.diagnostics.map((d) => d.code), ['I001']);
    assert.deepEqual(crossref.analyzeAll(sources, true)[1].analysis.diagnostics, []);
});

test('the named declarations of a source are listed from its syntax', () => {
    const text = 'const Int a = 1;\nschema Row { Text key; }\ntransform<Row -> Row> same = (r) -> r;\nexpand same(rows);\nautomaton m { }\nconst Int b = ;';
    const found = declared(text);
    assert.deepEqual(found.map((symbol) => [symbol.name, symbol.kind]), [['a', 'constant'], ['Row', 'schema'], ['same', 'function'], ['m', 'automaton']]);
    assert.deepEqual(found[0].span, { line: 1, column: 11, endLine: 1, endColumn: 12 });
    assert.deepEqual(declared('}}}'), []);
});