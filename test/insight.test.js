'use strict';

// Exercises what is shown above rules and automata and beside their parts: needed permissions, the simulation command, arming by configuration, hierarchies, and evaluation phases.

const test = require('node:test');
const assert = require('node:assert/strict');

const { analyze } = require('../src/lang/analyze');
const hierarchy = require('../src/lang/hierarchy');
const layouts = require('../src/lang/layouts');
const { lenses } = require('../src/lang/lenses');
const { phases } = require('../src/lang/phases');
const policy = require('../src/lang/policy');
const { simulation } = require('../src/lang/simulate');
const yaml = require('../src/lang/yaml');

function sanction(options = {}) {
    return 'Sanction { .target = e.subject, .layout = ' + (options.layout ?? '""') + ', .cite = ' + (options.cite ?? '{ P.2.1 }')
        + ', .measure = Measure::WARN, .duration = Duration::Permanent, .escalation = Escalation::None, .annotations = '
        + (options.annotations ?? '{}') + ', .attribution = Attribution::System, .dry_run = DryRun::InheritSafety }';
}

function rule(header, guard, verdict = '(e) -> e') {
    return header + ' { condition { trigger = Trigger::Atomic; guard = ' + guard + '; } => verdict = ' + verdict + '; }\n';
}

const ofKind = (source, context, kind) => lenses(analyze(source, context)).filter((lens) => lens.kind === kind);

test('a rule lists the permissions its sanctions need', () => {
    const source = rule('rule<Chat> r', 'Guard::Always', '(e) -> ' + sanction({ annotations: '{ Annotation::Notify("staff") }' })) + 'automaton a { use r; }\n';
    const all = ['minutiae.annotation.count', 'minutiae.annotation.measure', 'minutiae.annotation.notify'];
    assert.deepEqual(ofKind(source, {}, 'permissions').map((lens) => [lens.nodes, lens.missing]), [[all, null]]);
    const granted = policy.read(yaml.parse('alam:\n  system:\n    permissions: [minutiae.annotation.count]\n'));
    assert.deepEqual(ofKind(source, { policy: granted }, 'permissions')[0].missing, ['minutiae.annotation.measure', 'minutiae.annotation.notify']);
    // A unit that is not verified states nothing about permissions.
    assert.deepEqual(ofKind(rule('rule<Chat> r', 'Guard::Always'), {}, 'permissions'), []);
});

test('a layout adds the permissions of its annotations and of the commutation', () => {
    const context = {
        layouts: layouts.readFile(yaml.parse(['layouts:', '  toxic:', '    rule: "P.2.4"', '    measure: MUTE', '    duration: 3h',
            '    annotations: [ "@warn-first(2)" ]'].join('\n'))),
        siblings: [],
    };
    const source = rule('rule<Chat> r', 'Guard::Always', '(e) -> ' + sanction({ layout: '"toxic"', cite: '{}' })) + 'automaton a { use r; }\n';
    assert.deepEqual(ofKind(source, context, 'permissions')[0].nodes, ['minutiae.annotation.warn-first', 'minutiae.commute.mitigate']);
});

test('the simulation command takes its text from the guard where it can', () => {
    const command = (header, guard) => {
        const analysis = analyze(rule(header, guard));
        return simulation(analysis, analysis.declarations[0]).command;
    };
    assert.equal(command('rule<Chat> r', '(e) -> e.message == "ping"'), '/alam simulate chat <player> ping');
    assert.equal(command('rule<Chat> r', 'Guard::Always'), '/alam simulate chat <player> <message>');
    assert.equal(command('rule<Chat> r', '(e) -> e.message == "a" || e.length > 3'), '/alam simulate chat <player> <message>');
    assert.equal(command('rule<Evasion> r', '(e) -> e.score >= 0.8 && e.score < 0.95'), '/alam simulate evasion <player> 0.8');
    assert.equal(command('rule<Evasion> r', 'Guard::Always'), '/alam simulate evasion <player>');
    assert.equal(command('rule<Command> r', '(e) -> e.command == "op" && e.args == "x y"'), '/alam simulate command <player> op x y');
    assert.equal(command('rule<Quit> r', 'Guard::Always'), '/alam simulate quit <player>');
    assert.equal(command('rule<Login, Chat> r', '(l, c) -> c.message == "hi"'), '/alam simulate chat <player> hi');
    assert.deepEqual(ofKind(rule('rule<Chat> r', 'Guard::Always'), {}, 'simulate').map((lens) => [lens.name, lens.derived]), [['r', false]]);
});

test('arming is read from the configuration of a planned unit', () => {
    const listed = policy.read(yaml.parse('alam:\n  armed-automata: [a]\n'));
    assert.deepEqual([listed.armed('a'), listed.armed('b')], [true, false]);
    assert.equal(policy.read(yaml.parse('alam:\n  armed: true\n')).armed('b'), true);
    assert.equal(policy.read(yaml.parse('')).armed('a'), false);
    const source = 'automaton a { }\nautomaton b { }\n';
    const armed = (context) => ofKind(source, context, 'members').map((lens) => lens.armed);
    assert.deepEqual(armed({ policy: listed }), [true, false]);
    assert.deepEqual(armed({}), [null, null]);
    assert.deepEqual(armed({ policy: listed, origin: 'lib/x.alam' }), [null, null]);
});

const UNIT = 'template<Int N> guard g = (e) -> N > 0;\ntemplate<Int N> guard h = (e) -> g<N>(e);\n'
    + rule('rule<Chat> r', '(e) -> h<1>(e)') + 'automaton a { use r; }\nautomaton b : a { }\nautomaton c : a { }\n';

test('automata form a hierarchy by derivation', () => {
    const analysis = analyze(UNIT);
    assert.deepEqual(hierarchy.itemAt(analysis, 4, 11, 'automaton').at, { line: 4, column: 11, endLine: 4, endColumn: 12 });
    assert.equal(hierarchy.itemAt(analysis, 4, 11, 'template'), null);
    assert.equal(hierarchy.itemAt(analysis, 1, 1, 'automaton'), null);
    assert.deepEqual(hierarchy.parents(analysis, 'b').map((item) => item.name), ['a']);
    assert.deepEqual(hierarchy.parents(analysis, 'a'), []);
    assert.deepEqual(hierarchy.descendants(analysis, 'a').map((item) => item.name), ['b', 'c']);
    assert.deepEqual(hierarchy.descendants(analysis, 'c'), []);
});

test('templates form a hierarchy by instantiation', () => {
    const analysis = analyze(UNIT);
    assert.equal(hierarchy.itemAt(analysis, 1, 23, 'template').name, 'g');
    const shown = (found) => found.map((entry) => [entry.item.kind, entry.item.name, entry.sites.map((site) => site.line)]);
    assert.deepEqual(shown(hierarchy.callers(analysis, 'g')), [['template', 'h', [2]]]);
    assert.deepEqual(shown(hierarchy.callers(analysis, 'h')), [['rule', 'r', [3]]]);
    assert.deepEqual(shown(hierarchy.callees(analysis, 'r')), [['template', 'h', [3]]]);
    assert.deepEqual(shown(hierarchy.callees(analysis, 'h')), [['template', 'g', [2]]]);
    assert.deepEqual(hierarchy.callees(analysis, 'g'), []);
    assert.deepEqual(hierarchy.callers(analysis, 'absent'), []);
});

test('the parts of rules and templates carry their phase', () => {
    assert.deepEqual(phases(analyze(UNIT)), [
        { startLine: 1, endLine: 1, phase: 'query' },
        { startLine: 2, endLine: 2, phase: 'query' },
        { startLine: 3, endLine: 3, phase: 'load' },
        { startLine: 3, endLine: 3, phase: 'query' },
        { startLine: 3, endLine: 3, phase: 'pure' },
    ]);
    assert.deepEqual(phases(analyze('template<Int N> verdict v = (e) -> e;')), [{ startLine: 1, endLine: 1, phase: 'pure' }]);
    assert.doesNotThrow(() => phases(analyze('rule<Chat> r {')));
});