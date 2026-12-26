'use strict';

// Exercises the rule registry: the reader of the rule file, the citation check, and the description of a cited rule.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { analyze } = require('../src/lang/analyze');
const { render } = require('../src/lang/diagnostics');
const { inspect } = require('../src/lang/inspect');
const rulebook = require('../src/lang/rulebook');

const YAML = [
    '# registry',
    'rules:',
    '  "P.1.1": "Respect all players"  # trailing',
    "  'P.2.1': { text: \"No spam, ever\", limitation: 30d }",
    '  P.3.1:',
    '    text: Plain text here',
    '    limitation: 7d',
    '  "bad": "x"',
    '  "P.4.1": ""',
    'other:',
    '  "P.9.9": "not a rule"',
].join('\r\n');

test('the rule file is read in its three entry forms', () => {
    const rules = rulebook.read(YAML);
    assert.deepEqual([...rules.keys()], ['P.1.1', 'P.2.1', 'P.3.1']);
    assert.deepEqual(rules.get('P.1.1'), { id: 'P.1.1', text: 'Respect all players', limitation: null, line: 3 });
    assert.deepEqual(rules.get('P.2.1'), { id: 'P.2.1', text: 'No spam, ever', limitation: '30d', line: 4 });
    assert.deepEqual(rules.get('P.3.1'), { id: 'P.3.1', text: 'Plain text here', limitation: '7d', line: 5 });
    assert.equal(rulebook.read('layouts:\n  a: b\n').size, 0);
});

test('R001: a citation of a rule the registry does not hold', () => {
    const rules = rulebook.read(YAML);
    const loose = analyze('const Rule r = P.9.9;\nconst Rule[] rs = { P.1.1, (P.8.8) };', { rules }).diagnostics;
    assert.deepEqual(loose.map((d) => [d.code, d.severity, d.line, d.column]), [['A004', 'warning', 1, 16], ['A004', 'warning', 2, 29]]);
    // The server looks for a citation in what is reachable from the bodies of the rules; only there it is an error.
    const unit = (guard, cited) => 'rule<Chat> r { condition { trigger = Trigger::Atomic; guard = ' + guard + '; } => verdict = (e) -> '
        + 'Sanction { .target = e.subject, .layout = "", .cite = { ' + cited + ' }, .measure = Measure::WARN, .duration = Duration::Permanent, '
        + '.escalation = Escalation::None, .annotations = {}, .attribution = Attribution::System, .dry_run = DryRun::InheritSafety }; }\n'
        + 'automaton a { use r; }\n';
    const found = (source) => analyze(source, { rules }).diagnostics.map((d) => d.code);
    assert.deepEqual(found(unit('(e) -> precedent(e.subject, P.9.9) > 0', 'P.8.8') + 'const Rule spare = P.7.7;'), ['R001', 'R001', 'A004']);
    const template = 'template<Int N> guard g = (e) -> precedent(e.subject, P.9.9) > N;\n';
    assert.deepEqual(found(template), ['A004']);
    assert.deepEqual(found(template + unit('(e) -> g<1>(e)', 'P.1.1')), ['R001']);
    assert.deepEqual(analyze('const Rule r = P.2.1;', { rules }).diagnostics, []);
    assert.deepEqual(analyze('const Rule r = P.9.9;').diagnostics, []);
});

test('a cited rule is described from the registry', () => {
    const rules = rulebook.read(YAML);
    const analysis = analyze('const Rule r = P.2.1;\nconst Rule q = P.9.9;', { rules });
    assert.deepEqual(inspect(analysis, 1, 16).rule, { id: 'P.2.1', text: 'No spam, ever', limitation: '30d' });
    assert.equal(inspect(analysis, 2, 16).rule, null);
    assert.equal(inspect(analysis, 1, 7).rule, null);
    assert.equal(inspect(analyze('const Rule r = P.2.1;'), 1, 16).rule, null);
});

// The rule file of the plugin lies beside the extension directory; a checkout that holds the extension alone has none, and the test is skipped.
const SHIPPED = path.join(__dirname, '..', '..', 'src', 'main', 'resources', 'rules.yml');

test('the rule file shipped with the plugin is read', { skip: !fs.existsSync(SHIPPED) }, () => {
    const rules = rulebook.read(fs.readFileSync(SHIPPED, 'utf8'));
    assert.equal(rules.size, 9);
    assert.equal(rules.get('P.2.4').text, 'No toxic behaviour toward other players');
});