'use strict';

// Holds the TextMate grammar in agreement with the language vocabulary and with the lexer refinements for rule identifiers, durations, ranges, and contextual words. Patterns are run through the JavaScript regular-expression engine; the grammar keeps to the syntax both engines share.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const language = require('../src/language');

const grammar = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'syntaxes', 'alam.tmLanguage.json'), 'utf8'));

function flatten(patterns, out) {
    for (const pattern of patterns) {
        if (pattern.include) {
            flatten(grammar.repository[pattern.include.slice(1)].patterns, out);
        } else {
            out.push({ name: pattern.name, regex: new RegExp(pattern.match ?? pattern.begin, 'g') });
        }
    }
    return out;
}

const rules = flatten(grammar.patterns, []);

/** Splits one line into [text, scope] pairs the way a TextMate tokenizer does: the leftmost match wins and ties go to the earlier rule. */
function tokenize(line) {
    const tokens = [];
    let at = 0;
    while (at < line.length) {
        let best = null;
        for (const rule of rules) {
            rule.regex.lastIndex = at;
            const match = rule.regex.exec(line);
            if (match !== null && match[0].length > 0 && (best === null || match.index < best.match.index)) {
                best = { rule, match };
            }
        }
        if (best === null) {
            break;
        }
        tokens.push([best.match[0], best.rule.name]);
        at = best.match.index + best.match[0].length;
    }
    return tokens;
}

function scopeOf(line, text) {
    const token = tokenize(line).find((t) => t[0] === text);
    return token === undefined ? null : token[1];
}

test('every pattern compiles', () => {
    const visit = (patterns) => {
        for (const pattern of patterns) {
            for (const key of ['match', 'begin', 'end']) {
                if (pattern[key] !== undefined) {
                    assert.doesNotThrow(() => new RegExp(pattern[key]), pattern[key]);
                }
            }
            if (pattern.patterns) {
                visit(pattern.patterns);
            }
        }
    };
    for (const entry of Object.values(grammar.repository)) {
        visit(entry.patterns);
    }
});

test('every keyword is classified', () => {
    for (const keyword of language.KEYWORDS) {
        const [text, scope] = tokenize(keyword)[0];
        assert.equal(text, keyword);
        assert.ok(scope.startsWith('keyword.') || scope === 'constant.language.boolean.alam', keyword + ' -> ' + scope);
    }
});

test('an identifier prefixed by a keyword is not a keyword', () => {
    assert.equal(scopeOf('selected', 'selected'), null);
    assert.equal(scopeOf('imports', 'imports'), null);
});

test('intrinsics and built-ins are classified at application sites', () => {
    for (const name of language.INTRINSICS) {
        assert.equal(tokenize(name + '(x)')[0][1], 'support.function.intrinsic.alam', name);
    }
    for (const name of language.BUILTIN_FUNCTIONS) {
        assert.equal(tokenize(name + '()')[0][1], 'support.function.builtin.alam', name);
    }
    assert.equal(scopeOf('const Int length = 3;', 'length'), null);
});

test('events and built-in types are classified', () => {
    for (const event of language.EVENTS) {
        assert.equal(scopeOf('rule<' + event + '> r', event), 'support.class.event.alam', event);
    }
    assert.equal(scopeOf('rule<Chat, Break> r', 'Break'), 'support.class.event.alam');
    for (const name of [...language.TYPE_NAMES, ...language.SUM_ROOTS, ...language.CONSTRUCTION_HEADS.filter((h) => h !== 'Rule'), language.BASE_EVENT]) {
        assert.equal(tokenize(name)[0][1], 'support.type.alam', name);
    }
});

test('rule identifiers are greedy and a lone P is not one', () => {
    assert.deepEqual(tokenize('P.2.1 P'), [['P.2.1', 'constant.other.rule-id.alam']]);
});

test('ranges lex as literal, range operator, literal', () => {
    assert.deepEqual(tokenize('1d..7d').map((t) => t[1]),
        ['constant.numeric.duration.alam', 'keyword.operator.range.alam', 'constant.numeric.duration.alam']);
    assert.deepEqual(tokenize('1..3').map((t) => t[1]),
        ['constant.numeric.integer.alam', 'keyword.operator.range.alam', 'constant.numeric.integer.alam']);
    assert.deepEqual(tokenize('0.95'), [['0.95', 'constant.numeric.real.alam']]);
    assert.deepEqual(tokenize('1d12h30m'), [['1d12h30m', 'constant.numeric.duration.alam']]);
});

test('a keyword after a dot is a member name', () => {
    const tokens = tokenize('.rule = P.1.1');
    assert.deepEqual(tokens[0], ['.rule', 'meta.member.alam']);
    assert.deepEqual(tokens[2], ['P.1.1', 'constant.other.rule-id.alam']);
    assert.deepEqual(tokenize('e.guard')[0], ['.guard', 'meta.member.alam']);
});

test('contextual words are keywords in their position only', () => {
    assert.equal(scopeOf('rule<Chat> r exclusive {', 'exclusive'), 'keyword.other.contextual.alam');
    assert.equal(scopeOf('automaton a { priority -3; }', 'priority'), 'keyword.other.contextual.alam');
    assert.equal(scopeOf('const Int exclusive = 1;', 'exclusive'), null);
    assert.equal(scopeOf('const Int priority = exclusive;', 'priority'), null);
});

test('operators are split by maximal munch', () => {
    assert.deepEqual(tokenize('a => b -> c >= d == e = f != !g').map((t) => t[0]), ['=>', '->', '>=', '==', '=', '!=', '!']);
    assert.deepEqual(tokenize('Measure::MUTE'), [['Measure::MUTE', 'meta.path.alam']]);
});