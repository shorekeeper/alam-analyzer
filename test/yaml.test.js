'use strict';

// Exercises the YAML subset reader: mappings, sequences, flow collections, scalars, comments, and its totality over malformed input.

const test = require('node:test');
const assert = require('node:assert/strict');

const { parse } = require('../src/lang/yaml');

/** Converts mappings to plain objects, so a parsed document compares against a literal. */
function plain(value) {
    if (value instanceof Map) {
        return Object.fromEntries([...value].map(([key, item]) => [key, plain(item)]));
    }
    return Array.isArray(value) ? value.map(plain) : value;
}

test('mappings, flow collections, and scalars are read', () => {
    const text = [
        '# comment', 'a: 1', 'b: "x # y"  # trailing', 'c:', '  d: [ "7d", 30d, permanent ]', '  e: { id: admin, permission: p.q }',
        'f:', '  - one', '  - "@two(x)"', 'g: []', 'h:', "i: 'it''s'",
    ].join('\r\n');
    assert.deepEqual(plain(parse(text)), {
        a: '1', b: 'x # y', c: { d: ['7d', '30d', 'permanent'], e: { id: 'admin', permission: 'p.q' } }, f: ['one', '@two(x)'], g: [],
        h: null, i: "it's",
    });
});

test('sequences of mappings and sequences at the indentation of their key are read', () => {
    const text = ['tokens:', '  - token: "t1"', '    role: read', '  - { token: t2, role: write }', 'same:', '- a', '- b'].join('\n');
    assert.deepEqual(plain(parse(text)), { tokens: [{ token: 't1', role: 'read' }, { token: 't2', role: 'write' }], same: ['a', 'b'] });
});

test('reading is total', () => {
    const deep = Array.from({ length: 200 }, (unused, n) => ' '.repeat(n) + 'k:').join('\n');
    for (const text of ['', '[[[[', ': :\n  - - -\n\t x', 'a: {b: [c, {d', '- '.repeat(50), deep, 'a: ' + '['.repeat(1000), 'a: |\n  x\n  y']) {
        assert.doesNotThrow(() => parse(text), text.slice(0, 20));
    }
    assert.deepEqual(plain(parse('')), {});
    assert.deepEqual(plain(parse('a: |\n  x\n  y\nb: 1')), { a: 'x\ny', b: '1' });
});