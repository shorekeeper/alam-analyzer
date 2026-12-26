'use strict';

// Exercises the pattern judgements: the faults every dialect rejects, and the subset both dialects read alike.

const test = require('node:test');
const assert = require('node:assert/strict');

const { fault, portable } = require('../src/lang/pattern');

test('faults every dialect rejects are found', () => {
    assert.equal(fault('(a'), 'Unclosed group');
    assert.equal(fault('a)'), "Unmatched closing ')'");
    assert.equal(fault('[ab'), 'Unclosed character class');
    assert.equal(fault('*a'), "Dangling meta character '*'");
    assert.equal(fault('a|+'), "Dangling meta character '+'");
    // assert.equal(fault('(?b)'), "Dangling meta character '?'".replace('?', '?') === '' ? '' : null);
});

test('what a dialect may accept is not reported', () => {
    for (const pattern of ['', 'a+', '(a|b)*', '[(]', '[]a]', '\\(', '\\Q(\\E', '[a[b](]', '(?x) a # (', 'a{', '\\c)', '(?:a)?', '^*']) {
        assert.equal(fault(pattern), null, pattern);
    }
});

test('portable patterns compile and match', () => {
    for (const pattern of ['(buy|sell)[ _-]*(coins|op)', 'https?://', 'discord[.]gg', '^a.b', '(?:ab)+?c', '\\d+\\.\\d+', '[^a-z]', '']) {
        assert.notEqual(portable(pattern), null, pattern);
    }
    assert.equal(portable('[0-9]+').regex.test('abc123'), true);
    assert.equal(portable('[0-9]+').regex.test('abc'), false);
    assert.equal(portable('^b').regex.test('abc'), false);
    assert.deepEqual([portable('a.b').dotted, portable('a[.]b').dotted, portable('a\\.b').dotted], [true, false, false]);
});

test('constructs the dialects read differently are not portable', () => {
    for (const pattern of ['a$', 'a{2}', '(?i)a', 'a++', '\\s', '\\bfoo', '[a&&b]', '[\\d]', '[a-b-c]', '[]a]', ']', '(a', '\\']) {
        assert.equal(portable(pattern), null, pattern);
    }
});