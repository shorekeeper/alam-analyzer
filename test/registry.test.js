'use strict';

// Exercises what points into the data files: the definition of a cited rule and of a layout key, the lines of layout keys, related positions of diagnostics, and the documentation of diagnostic codes.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { analyze } = require('../src/lang/analyze');
const codes = require('../src/lang/codes');
const layouts = require('../src/lang/layouts');
const navigate = require('../src/lang/navigate');
const rulebook = require('../src/lang/rulebook');
const yaml = require('../src/lang/yaml');

const RULES = rulebook.read('rules:\n  "P.2.1": "b"\n  "P.2.4": "c"\n');
const LAYOUT_TEXT = ['layouts:', '  _base:', '    rule: "P.2.4"', '  toxic:', '    extends: _base', '    measure: MUTE', '    duration: 3h'].join('\n');
const FAR = { key: 'far', isPrivate: false, extendsKey: null, rule: 'P.2.4', measure: 'MUTE', duration: { permanent: false, millis: 3600000n }, escalation: null, annotations: [] };

const CONTEXT = {
    origin: 'm.alam',
    rules: RULES,
    layouts: layouts.readFile(yaml.parse(LAYOUT_TEXT)),
    siblings: [{ name: 'b.alam', layouts: [FAR], certain: true }],
    files: { rules: '/data/rules.yml', layouts: '/data/layouts.yml', layoutLines: layouts.keyLines(LAYOUT_TEXT) },
};

function sanction(layout, annotations = '{}') {
    return 'Sanction { .target = e.subject, .layout = ' + layout + ', .cite = { P.2.1 }, .measure = Measure::MUTE, .duration = Duration::Fixed(2h), '
        + '.escalation = Escalation::None, .annotations = ' + annotations + ', .attribution = Attribution::System, .dry_run = DryRun::InheritSafety }';
}

function chatRule(descriptor) {
    return 'rule<Chat> r { condition { trigger = Trigger::Atomic; guard = Guard::Always; } => verdict = (e) -> ' + descriptor + '; }\nautomaton a { use r; }\n';
}

/** Looks the registry up at the nth occurrence of a text in a source. */
function lookup(source, needle, nth = 0, context = CONTEXT) {
    let offset = -1;
    for (let i = 0; i <= nth; i++) {
        offset = source.indexOf(needle, offset + 1);
        assert.ok(offset >= 0, needle);
    }
    const before = source.slice(0, offset);
    return navigate.registry(analyze(source, context), before.split('\n').length, offset - before.lastIndexOf('\n'));
}

const line = (n) => ({ line: n, column: 1, endLine: n, endColumn: 1 });

test('the lines of layout keys are found below the layouts section', () => {
    assert.deepEqual([...layouts.keyLines(LAYOUT_TEXT)], [['_base', 2], ['toxic', 4]]);
    assert.deepEqual([...layouts.keyLines('other:\n  x: 1\nlayouts:\n  "a b":\n    rule: x\n  c: {}\n  c: {}\n')], [['a b', 4], ['c', 6]]);
    assert.deepEqual([...layouts.keyLines('')], []);
});

test('a cited rule and a layout key lead into the data files', () => {
    const source = chatRule(sanction('"toxic"', '{ Annotation::Reason("toxic") }'));
    assert.deepEqual(lookup(source, 'P.2.1'), { file: '/data/rules.yml', unit: null, span: line(2) });
    assert.deepEqual(lookup(source, '"toxic"'), { file: '/data/layouts.yml', unit: null, span: line(4) });
    // The same text elsewhere is no layout key.
    assert.equal(lookup(source, '"toxic"', 1), null);
    assert.equal(lookup(source, 'Sanction'), null);
    assert.equal(lookup(source, 'P.2.1', 0, { rules: RULES }), null);
    assert.equal(lookup(chatRule(sanction('"nowhere"')), '"nowhere"'), null);
});

test('a stamped layout leads to the unit that stamps it', () => {
    const branched = chatRule(sanction('select { e.length > 3 => "toxic", otherwise => "far" }'));
    assert.deepEqual(lookup(branched, '"far"'), { file: null, unit: 'b.alam', span: line(1) });
    assert.deepEqual(lookup(branched, '"toxic"'), { file: '/data/layouts.yml', unit: null, span: line(4) });

    const stamping = 'schema Row { Text key; }\nmatrix<Row> rows { row("k"); }\n'
        + 'transform<Row -> Layout> mk = (r) -> Layout { .key = r.key, .rule = P.2.4, .reason = "r", .measure = Measure::MUTE, '
        + '.duration = Duration::Fixed(1h), .escalation = Escalation::None, .annotations = {} };\nexpand mk(rows);\n' + chatRule(sanction('"k"'));
    assert.deepEqual(lookup(stamping, '"k"', 1), { file: null, unit: null, span: { line: 4, column: 1, endLine: 4, endColumn: 7 } });
});

test('a duplicate definition points at the first one', () => {
    const [d] = analyze('const Int a = 1; const Int a = 2;').diagnostics;
    assert.deepEqual([d.code, d.related], ['E014', [{ span: { line: 1, column: 11, endLine: 1, endColumn: 12 }, message: "first definition of 'a'" }]]);
    assert.equal(Object.hasOwn(analyze('const Int x = ;').diagnostics[0], 'related'), false);

    const context = { origin: 'm.alam', load: (name) => (name === 'lib.alam' ? { text: 'const Int a = 1;', file: '/d/lib.alam' } : null) };
    const imported = analyze('import "lib.alam";\nconst Int a = 2;', context).diagnostics.find((found) => found.code === 'E014');
    assert.deepEqual(imported.related, [{ file: '/d/lib.alam', span: { line: 1, column: 11, endLine: 1, endColumn: 12 }, message: "first definition of 'a'" }]);
});

test('a finding against a layout of the layout file points at its definition', () => {
    const found = analyze(chatRule(sanction('"toxic"')), CONTEXT).diagnostics.find((d) => d.code === 'R013');
    assert.deepEqual(found.related, [{ file: '/data/layouts.yml', span: line(4), message: "layout '::toxic' is defined here" }]);
});

test('every code the analyzer reports is documented', () => {
    const directory = path.join(__dirname, '..', 'src', 'lang');
    const reported = new Set();
    for (const name of fs.readdirSync(directory).filter((file) => file.endsWith('.js'))) {
        for (const m of fs.readFileSync(path.join(directory, name), 'utf8').matchAll(/'([LPEVRWIA][0-9]{3})'/g)) {
            reported.add(m[1]);
        }
    }
    assert.ok(reported.size > 80);
    for (const code of reported) {
        assert.notEqual(codes.describe(code), null, code);
    }
    assert.deepEqual(codes.describe('L004').phase, 'Lexing');
    assert.ok(codes.render('E005').startsWith('# E005\n\n**Phase:** Type checking\n\n'));
    assert.equal(codes.describe('Z999'), null);
    assert.equal(codes.render('toString'), null);
    assert.deepEqual([...codes.UNNECESSARY].sort(), ['E012', 'W003']);
});