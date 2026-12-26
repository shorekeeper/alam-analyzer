'use strict';

// Exercises semantic classification: symbol kinds and modifiers, angle brackets against relational operators, contextual keywords, and the agreement of the custom token type with the manifest.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { analyze } = require('../src/lang/analyze');
const { TOKEN_TYPES, TOKEN_MODIFIERS, semanticTokens } = require('../src/lang/semantic');

/** Renders every classified token of a source as 'text:type' or 'text:type:modifiers'. */
function marks(source) {
    const lines = source.split('\n');
    return semanticTokens(analyze(source)).map((mark) => {
        const text = lines[mark.line - 1].slice(mark.column - 1, mark.column - 1 + mark.length);
        return text + ':' + mark.type + (mark.modifiers.length === 0 ? '' : ':' + mark.modifiers.join(','));
    });
}

const UNIT = [
    'template<Int N> guard g = (e) -> N < 3;',
    'rule<Chat> r exclusive { condition { trigger = Trigger::Atomic; guard = (e) -> g<1>(e); } => verdict = (e) -> e; }',
    'automaton a { priority 1; use r; override<Chat> use r; }',
].join('\n');

test('names are classified by the kind of their symbol', () => {
    assert.deepEqual(marks('const Int LIMIT = 5;\nconst Int x = LIMIT + 1;'), [
        'Int:type:defaultLibrary', 'LIMIT:variable:declaration,readonly', 'Int:type:defaultLibrary', 'x:variable:declaration,readonly',
        'LIMIT:variable:readonly',
    ]);
    const unit = marks(UNIT);
    for (const expected of ['Chat:interface:defaultLibrary', 'r:class:declaration', 'r:class', 'a:namespace:declaration',
        'Trigger:enum:defaultLibrary', 'Atomic:enumMember:defaultLibrary', 'g:function:declaration,guard', 'g:function:guard',
        'N:parameter:declaration,readonly', 'e:parameter:declaration']) {
        assert.ok(unit.includes(expected), expected);
    }
});

test('fields are properties, declared where their schema declares them', () => {
    assert.deepEqual(marks('schema Row { Text key; }\ntransform<Row -> Row> same = (r) -> r with { .key = r.key };'), [
        'Row:struct:declaration', 'Text:type:defaultLibrary', 'key:property:declaration', '<:angleBracket', 'Row:struct', 'Row:struct',
        '>:angleBracket', 'same:function:declaration', 'r:parameter:declaration', 'r:parameter', 'key:property', 'r:parameter',
        'key:property',
    ]);
});

test('list brackets are told from relational operators', () => {
    const unit = marks(UNIT);
    assert.equal(unit.filter((mark) => mark.endsWith(':angleBracket')).length, 8);
    assert.deepEqual(marks('const Bool b = 1 < 2;').filter((mark) => mark.endsWith(':angleBracket')), []);
});

test('contextual words are keywords in their position', () => {
    assert.deepEqual(marks(UNIT).filter((mark) => mark.endsWith(':keyword')), ['exclusive:keyword', 'priority:keyword']);
    assert.deepEqual(marks('const Int priority = 1;').filter((mark) => mark.endsWith(':keyword')), []);
});

test('classified tokens are in source order and carry known types and modifiers', () => {
    const tokens = semanticTokens(analyze(UNIT));
    for (let i = 0; i < tokens.length; i++) {
        assert.ok(TOKEN_TYPES.includes(tokens[i].type), tokens[i].type);
        assert.ok(tokens[i].modifiers.every((modifier) => TOKEN_MODIFIERS.includes(modifier)));
        if (i > 0) {
            const before = tokens[i - 1];
            assert.ok(tokens[i].line > before.line || (tokens[i].line === before.line && tokens[i].column >= before.column + before.length));
        }
    }
});

test('templates carry their kind and environment reads carry their effect', () => {
    const found = marks('template<Int N> guard g = (e) -> now() > N;\ntemplate<Int N> verdict v = (e) -> e;\nconst Int x = Guard::Always;');
    for (const expected of ['g:function:declaration,guard', 'v:function:declaration,verdict', 'now:function:defaultLibrary,query',
        'Always:enumMember:defaultLibrary,guard']) {
        assert.ok(found.includes(expected), expected);
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    assert.deepEqual(manifest.contributes.semanticTokenModifiers.map((entry) => entry.id), ['guard', 'verdict', 'query']);
});

test('the custom token type is contributed by the manifest', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    const contributed = manifest.contributes.semanticTokenTypes.map((entry) => entry.id);
    assert.ok(TOKEN_TYPES.includes('angleBracket'));
    assert.deepEqual(contributed, ['angleBracket']);
    assert.ok(Object.hasOwn(manifest.contributes.semanticTokenScopes[0].scopes, 'angleBracket'));
});