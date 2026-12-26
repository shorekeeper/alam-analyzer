'use strict';

// Holds the grammar table closed and in agreement with the parser: every production a right-hand side names is defined, and every node the parser builds maps to a defined production.

const test = require('node:test');
const assert = require('node:assert/strict');

const { Diagnostics, render } = require('../src/lang/diagnostics');
const grammar = require('../src/lang/grammar');
const { lex } = require('../src/lang/lexer');
const { children } = require('../src/lang/locate');
const { parse } = require('../src/lang/parser');

// One source that reaches every node kind of the parser.
const SOURCE = [
    'import "lib/a.alam";',
    'const Int[] xs = { 1, -2, 1.5, 3h, P.1.1 };',
    'schema Row { Text key; }',
    'matrix<Row> rows { row("k"); }',
    'transform<Row -> Row> same = (r) -> r with { .key = r.key };',
    'expand same(rows);',
    'template<Int N> where { N >= 0; } guard g = (e) -> match (N) { 1 => true, 2..3 where N > 2 => false, A::B => true, _ => select { N > 5 => true, otherwise => false } };',
    'template<> guard g<_, 1..2, 3> = (e) -> a && b where { a = true, b = !a };',
    'rule<Chat> r exclusive { condition { trigger = Trigger::Atomic; guard = g<1>(e); } => verdict = (e) -> Sanction { .target = e.subject, .list = { .a = 1 } }; }',
    'automaton a : b { priority -1; use r; override<Chat> use r; }',
].join('\n');

const EXPECTED_KINDS = [
    'AnySpec', 'Arm', 'ArrayType', 'Automaton', 'Binary', 'Binding', 'BoolLit', 'Branch', 'Call', 'Const', 'DurLit', 'Expand',
    'FieldInit', 'GivenSpec', 'Import', 'Instantiate', 'IntLit', 'IntPat', 'Lambda', 'ListLit', 'Match', 'Matrix', 'MatrixRow',
    'Member', 'NameRef', 'NamedType', 'Override', 'PathPat', 'PathRef', 'Priority', 'RangePat', 'RangeSpec', 'RealLit', 'RecordLit',
    'Rule', 'RuleLit', 'Schema', 'SchemaField', 'Select', 'Template', 'TemplateParam', 'TemplateSpec', 'TextLit', 'Transform',
    'Unary', 'Use', 'Where', 'WildPat', 'With',
];

function everyNode(declarations) {
    const out = [];
    const visit = (node) => {
        out.push(node);
        for (const child of children(node)) {
            visit(child.node);
        }
    };
    declarations.forEach(visit);
    return out;
}

test('every production named on a right-hand side is defined', () => {
    for (const [name, body] of Object.entries(grammar.PRODUCTIONS)) {
        const names = body.replace(/"[^"]*"/g, ' ').match(/[a-z][a-z-]*/g) ?? [];
        for (const referenced of names) {
            assert.ok(Object.hasOwn(grammar.PRODUCTIONS, referenced), name + ' names ' + referenced);
        }
    }
});

test('every production except the start symbol is reachable', () => {
    const referenced = new Set();
    for (const body of Object.values(grammar.PRODUCTIONS)) {
        for (const name of body.replace(/"[^"]*"/g, ' ').match(/[a-z][a-z-]*/g) ?? []) {
            referenced.add(name);
        }
    }
    for (const name of Object.keys(grammar.PRODUCTIONS)) {
        assert.ok(name === 'unit' || referenced.has(name), name);
    }
});

test('every node kind maps to a defined production', () => {
    const diagnostics = new Diagnostics();
    const declarations = parse(lex(SOURCE, diagnostics), diagnostics);
    assert.deepEqual(diagnostics.all().map(render), []);
    const nodes = everyNode(declarations);
    assert.deepEqual([...new Set(nodes.map((node) => node.kind))].sort(), EXPECTED_KINDS);
    for (const node of nodes) {
        assert.ok(Object.hasOwn(grammar.PRODUCTIONS, grammar.productionOf(node)), node.kind);
    }
});

test('every declaration keyword names a defined production', () => {
    for (const production of Object.values(grammar.DECLARATION_KEYWORDS)) {
        assert.ok(Object.hasOwn(grammar.PRODUCTIONS, production), production);
    }
});

test('a production renders as one terminated line', () => {
    assert.equal(grammar.render('branch'), 'branch = expr "=>" expr ;');
});