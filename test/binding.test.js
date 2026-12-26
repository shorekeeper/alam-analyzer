'use strict';

// Exercises layouts and policy: the layout file reader and compiler, the policy reader, and the checks of sanctions against layouts, grants, and annotation relations.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { analyze } = require('../src/lang/analyze');
const layouts = require('../src/lang/layouts');
const policy = require('../src/lang/policy');
const rulebook = require('../src/lang/rulebook');
const yaml = require('../src/lang/yaml');

const RULES = rulebook.read('rules:\n  "P.1.1": "a"\n  "P.2.1": "b"\n  "P.2.4": { text: "c", limitation: 1d }\n');

const FILE = layouts.readFile(yaml.parse([
    'layouts:',
    '  _base:', '    rule: "P.2.4"', '    annotations:', '      - "@warn-first(2)"',
    '  toxic:', '    extends: _base', '    measure: MUTE', '    duration: 3h', '    escalation: [ "3h", "1d" ]',
    '  cheat:', '    rule: "P.2.4"', '    measure: CUSTODY',
    '  orphan:', '    extends: nowhere', '    measure: MUTE', '    duration: 1h',
    '  ghostly:', '    rule: "P.9.9"', '    measure: WARN',
    '  loop_a:', '    extends: loop_b', '  loop_b:', '    extends: loop_a',
    '  broken:', '    rule: "P.2.4"', '    measure: MUTE', '    duration: soon',
    '  inline:', '    rule: "P.2.4"', '    measure: WARN', '    annotations: [ "@reason(x)" ]',
    '  odd:', '    rule: "P.2.4"', '    measure: WARN', '    annotations: [ "evidence" ]',
].join('\n')));

const FRESH = { key: 'fresh', isPrivate: false, extendsKey: null, rule: 'P.1.1', measure: 'KICK', duration: null, escalation: null, annotations: [] };

function policyOf(permissions, allowAll = false) {
    return policy.read(yaml.parse([
        'annotations:', '  implies:', '    shadow: [silent]', '  requires:', '    ghost: [evidence]', '  conflicts:', '    - [silent, notify]',
        'alam:', '  system:', '    allow-all: ' + allowAll, '    permissions: [' + permissions.join(', ') + ']',
    ].join('\n')));
}

function sanction(measure, term, options = {}) {
    return 'Sanction { .target = e.subject, .layout = ' + (options.layout ?? '""') + ', .cite = { P.2.1 }, .measure = ' + measure
        + ', .duration = ' + term + ', .escalation = Escalation::None, .annotations = ' + (options.annotations ?? '{}')
        + ', .attribution = Attribution::System, .dry_run = DryRun::InheritSafety }';
}

function chatRule(descriptor, trigger = 'Trigger::Atomic') {
    return 'rule<Chat> r { condition { trigger = ' + trigger + '; guard = Guard::Always; } => verdict = (e) -> ' + descriptor
        + '; }\nautomaton a { use r; }\n';
}

const BASE = { rules: RULES, layouts: FILE, siblings: [] };
const found = (source, context = BASE) => analyze(source, context).diagnostics.map((d) => d.code);
const under = (layout, measure, term, annotations) => chatRule(sanction(measure, term, { layout: '"' + layout + '"', annotations }));

test('the layout file compiles to the invocable layouts', () => {
    const view = layouts.compile(FILE, [], RULES);
    assert.deepEqual([...view.keys()].sort(), ['cheat', 'toxic']);
    const toxic = view.get('toxic');
    assert.deepEqual([toxic.rule, toxic.measure, toxic.duration.millis, toxic.annotations], ['P.2.4', 'MUTE', 10800000n, ['warn-first']]);
    assert.deepEqual(toxic.escalation.map((rung) => rung.millis), [10800000n, 86400000n]);
    assert.equal(view.get('cheat').duration, null);
    assert.equal(view.has('odd'), false);
    assert.ok(layouts.compile(FILE, [], null).has('ghostly'));
});

test('stamped definitions join the file, which prevails', () => {
    const view = layouts.compile(FILE, [{ ...FRESH, key: 'toxic' }, FRESH, { ...FRESH, measure: 'WARN' }], RULES);
    assert.equal(view.get('toxic').measure, 'MUTE');
    assert.equal(view.get('fresh').measure, 'KICK');
});

test('the policy reads grants and annotation relations', () => {
    const p = policyOf(['minutiae.annotation.count']);
    assert.equal(p.grants('minutiae.annotation.count'), true);
    assert.equal(p.grants('minutiae.annotation.notify'), false);
    assert.equal(policyOf([], true).grants('anything'), true);
    assert.deepEqual([...p.closure(new Set(['shadow']))].sort(), ['shadow', 'silent']);
    assert.deepEqual(p.firstConflict(new Set(['notify', 'silent'])), ['silent', 'notify']);
    assert.deepEqual(p.firstMissing(new Set(['ghost'])), ['ghost', 'evidence']);
    assert.equal(p.firstMissing(new Set(['ghost', 'evidence'])), null);
    assert.equal(policy.read(yaml.parse('')).grants('minutiae.annotation.count'), false);
});

test('annotation tokens of the layout file are held to the catalogue', () => {
    const kept = (token) => layouts.readFile(yaml.parse(
        ['layouts:', '  k:', '    rule: "P.2.4"', '    measure: WARN', '    annotations:', '      - ' + JSON.stringify(token)].join('\n'))).has('k');
    for (const token of ['@warn-first(2)', '@notify(staff, audit)', '@decay(30d)', '@decay(permanent)', '@appeal(off)', '@evidence',
        '@evidence(required)', '@evidence(url="https://a/b,c", type=clip)', '@silent', '@silent()']) {
        assert.equal(kept(token), true, token);
    }
    for (const token of ['@warn-first(0)', '@warn-first(x)', '@notify', '@silent(x)', '@decay(soon)', '@appeal(maybe)', '@evidence(type=clip)',
        '@evidence(required, url=x)', '@evidence(url=a, url=b)', 'evidence', '@silent)', '@silent(a)b', '!@silent', '@reason(x)', '@nope']) {
        assert.equal(kept(token), false, token);
    }
});

test('R012: a layout that is not defined, only while the layouts are known in full', () => {
    assert.deepEqual(found(under('nope', 'Measure::MUTE', 'Duration::Permanent')), ['R012']);
    assert.deepEqual(found(under('toxic', 'Measure::MUTE', 'Duration::Permanent')), []);
    assert.deepEqual(found(under('odd', 'Measure::WARN', 'Duration::Permanent')), ['R012']);
    assert.deepEqual(found(under('nope', 'Measure::MUTE', 'Duration::Permanent'), { rules: RULES }), []);
    assert.deepEqual(found(under('nope', 'Measure::MUTE', 'Duration::Permanent'), { ...BASE, siblings: null }), []);
    assert.deepEqual(found(under('nope', 'Measure::MUTE', 'Duration::Permanent'),
        { ...BASE, siblings: [{ name: 'a.alam', layouts: [], certain: false }] }), []);
});

test('layouts stamped by the unit and by other units are bound', () => {
    const stamping = 'schema Row { Text key; }\nmatrix<Row> rows { row("k"); }\ntransform<Row -> Layout> mk = (r) -> Layout { .key = r.key, '
        + '.rule = P.1.1, .reason = "reason", .measure = Measure::MUTE, .duration = Duration::Fixed(1h), .escalation = Escalation::None, '
        + '.annotations = {} };\nexpand mk(rows);\n';
    const analysis = analyze(stamping + under('k', 'Measure::MUTE', 'Duration::Permanent'), BASE);
    assert.deepEqual(analysis.diagnostics.map((d) => d.code), []);
    assert.deepEqual([analysis.stamped.layouts.map((definition) => definition.key), analysis.stamped.certain], [['k'], true]);
    assert.deepEqual(found(under('fresh', 'Measure::KICK', 'Duration::Permanent'),
        { ...BASE, siblings: [{ name: 'a.alam', layouts: [FRESH], certain: true }] }), []);
});

test('R013: a fixed duration outside the guideline needs a ground', () => {
    assert.deepEqual(found(under('toxic', 'Measure::MUTE', 'Duration::Fixed(2h)')), ['R013']);
    assert.deepEqual(found(under('toxic', 'Measure::MUTE', 'Duration::Fixed(1d)')), []);
    assert.deepEqual(found(under('toxic', 'Measure::MUTE', 'Duration::Fixed(2h)', '{ Annotation::Depart("agreed") }')), []);
    assert.deepEqual(found(under('toxic', 'Measure::MUTE', 'Duration::Fixed(2h)', '{ Annotation::Depart(" ") }')), ['R013']);
});

test('R006: a temporal measure needs a span from the layout or the descriptor', () => {
    assert.deepEqual(found(under('cheat', 'Measure::MUTE', 'Duration::Permanent')), ['R006']);
    assert.deepEqual(found(under('cheat', 'Measure::MUTE', 'Duration::Fixed(1h)')), []);
});

test('R011: the trigger window is held to the limitation period of the rule of the layout', () => {
    const repeated = (within) => chatRule(sanction('Measure::MUTE', 'Duration::Permanent', { layout: '"toxic"' }),
        'Trigger::Repeated { .count = 3, .within = ' + within + ', .group_by = GroupBy::Subject }');
    assert.deepEqual(found(repeated('2d')), ['R011']);
    assert.deepEqual(found(repeated('12h')), []);
});

test('R009: grants of annotations, directives, layout annotations, and commutation', () => {
    const count = 'minutiae.annotation.count';
    const measure = 'minutiae.annotation.measure';
    const warnFirst = 'minutiae.annotation.warn-first';
    const withGrants = (...permissions) => ({ ...BASE, policy: policyOf(permissions) });
    const bare = (annotations) => chatRule(sanction('Measure::WARN', 'Duration::Permanent', { annotations }));
    assert.deepEqual(found(bare('{}'), withGrants(count, measure)), []);
    assert.deepEqual(found(bare('{}'), withGrants(measure)), ['R009']);
    assert.deepEqual(found(bare('{}'), withGrants(count)), ['R009']);
    assert.deepEqual(found(bare('{ Annotation::Notify("staff") }'), withGrants(count, measure)), ['R009']);
    assert.deepEqual(found(bare('{ Annotation::Reason("x") }'), withGrants(count, measure)), []);

    assert.deepEqual(found(under('toxic', 'Measure::MUTE', 'Duration::Permanent'), withGrants(count)), ['R009']);
    assert.deepEqual(found(under('toxic', 'Measure::MUTE', 'Duration::Permanent'), withGrants(count, warnFirst)), []);
    assert.deepEqual(found(under('toxic', 'Measure::SUSPENSION', 'Duration::Permanent'), withGrants(count, warnFirst)), ['R009']);
    assert.deepEqual(found(under('toxic', 'Measure::SUSPENSION', 'Duration::Permanent'), withGrants(count, warnFirst, 'minutiae.commute.aggravate')), []);
    assert.deepEqual(found(under('toxic', 'Measure::WARN', 'Duration::Permanent'), withGrants(count, warnFirst)), ['R009']);
    assert.deepEqual(found(under('toxic', 'Measure::WARN', 'Duration::Permanent'), withGrants(count, warnFirst, 'minutiae.commute.mitigate')), []);
});

test('R008: conflicts and requirements among annotations', () => {
    const open = { ...BASE, policy: policyOf([], true) };
    const bare = (annotations) => chatRule(sanction('Measure::WARN', 'Duration::Permanent', { annotations }));
    assert.deepEqual(analyze(bare('{ Annotation::Silent, Annotation::Notify("staff") }'), open).diagnostics.map((d) => d.message),
        ["rule 'r': annotations @silent and @notify conflict"]);
    assert.deepEqual(found(bare('{ Annotation::Shadow, Annotation::Notify("staff") }'), open), ['R008']);
    assert.deepEqual(analyze(bare('{ Annotation::Ghost }'), open).diagnostics.map((d) => d.message), ["rule 'r': @ghost requires @evidence"]);
    assert.deepEqual(found(bare('{ Annotation::Ghost, Annotation::Evidence }'), open), []);
    assert.deepEqual(found(under('toxic', 'Measure::MUTE', 'Duration::Permanent', '{ Annotation::Ghost }'), open), []);
});

// The data files of the plugin lie beside the extension directory; a checkout that holds the extension alone has none, and the test is skipped.
const RESOURCES = path.join(__dirname, '..', '..', 'src', 'main', 'resources');
const shipped = ['rules.yml', 'layouts.yml', 'config.yml'].every((name) => fs.existsSync(path.join(RESOURCES, name)));

test('the data files shipped with the plugin are read', { skip: !shipped }, () => {
    const text = (name) => fs.readFileSync(path.join(RESOURCES, name), 'utf8');
    const view = layouts.compile(layouts.readFile(yaml.parse(text('layouts.yml'))), [], rulebook.read(text('rules.yml')));
    assert.deepEqual([...view.keys()].sort(), ['cheating', 'griefing', 'killaura', 'toxic']);
    assert.deepEqual(view.get('killaura').annotations, ['evidence', 'shadow']);
    assert.equal(view.get('griefing').escalation[2].permanent, true);
    const p = policy.read(yaml.parse(text('config.yml')));
    assert.equal(p.grants('minutiae.annotation.notify'), true);
    assert.equal(p.grants('minutiae.annotation.ghost'), false);
    assert.equal(p.closure(new Set(['shadow'])).has('silent'), true);
    assert.deepEqual(p.firstMissing(new Set(['backdate'])), ['backdate', 'evidence']);
});