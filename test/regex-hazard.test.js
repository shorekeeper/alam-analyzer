'use strict';

// Exercises the pattern scanner over the shapes the compiler suite holds it to.

const test = require('node:test');
const assert = require('node:assert/strict');

const { check } = require('../src/lang/regex-hazard');

test('nested unbounded quantifiers are hazardous', () => {
    for (const pattern of ['(a+)+', '(a*)*', 'x(?:y+)*z', '(a+){2,}', '((a+)b)+']) {
        assert.notEqual(check(pattern), null, pattern);
    }
});

test('repeated identical alternatives are hazardous', () => {
    for (const pattern of ['(a|a)+', '(?:ab|c|ab)*']) {
        assert.notEqual(check(pattern), null, pattern);
    }
});

test('ordinary patterns pass', () => {
    for (const pattern of ['a+b*', '(ab)+', '(a|b)+', '(a+)?', '(a+){2}', '(a|a)', '(buy|sell|free)[ _-]*(coins|op|rank)']) {
        assert.equal(check(pattern), null, pattern);
    }
});

test('escapes, classes, and quoted spans are skipped', () => {
    for (const pattern of ['\\(a+\\)+', '[(+]+', '\\Q(a+)+\\E']) {
        assert.equal(check(pattern), null, pattern);
    }
});