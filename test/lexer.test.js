'use strict';

// Exercises the lexer: token classification with its maximal-munch refinements, payload decoding, positions and spans, every lexical diagnostic code, and the units shipped with the plugin.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const language = require('../src/language');
const { analyze } = require('../src/lang/analyze');
const { Diagnostics, render } = require('../src/lang/diagnostics');
const { lex } = require('../src/lang/lexer');
const { TokenKind } = require('../src/lang/tokens');

function scan(source) {
    const diagnostics = new Diagnostics();
    const tokens = lex(source, diagnostics);
    const kinds = [];
    for (let i = 0; i < tokens.size; i++) {
        kinds.push(tokens.kindName(i));
    }
    return { tokens, kinds, diagnostics: diagnostics.all() };
}

/** Returns the class names of a source that must lex without diagnostics. */
function kinds(source) {
    const result = scan(source);
    assert.deepEqual(result.diagnostics.map(render), []);
    return result.kinds;
}

function codes(source) {
    return scan(source).diagnostics.map((d) => d.code);
}

test('every keyword of the vocabulary has its own class', () => {
    for (const word of language.KEYWORDS) {
        assert.deepEqual(kinds(word), ['KW_' + word.toUpperCase(), 'EOF'], word);
    }
});

test('an identifier prefixed by a keyword is an identifier', () => {
    assert.deepEqual(kinds('selected imports'), ['IDENT', 'IDENT', 'EOF']);
});

test('contextual words are identifiers', () => {
    assert.deepEqual(kinds(language.CONTEXTUAL_WORDS.join(' ')), ['IDENT', 'IDENT', 'EOF']);
});

test('the wildcard is exactly one underscore', () => {
    assert.deepEqual(kinds('_ _x __'), ['WILDCARD', 'IDENT', 'IDENT', 'EOF']);
});

test('percent is an operator', () => {
    assert.deepEqual(kinds('7 % 3'), ['INT', 'PERCENT', 'INT', 'EOF']);
});

test('ranges lex as three tokens', () => {
    assert.deepEqual(kinds('1d..7d'), ['DURATION', 'DOTDOT', 'DURATION', 'EOF']);
    assert.deepEqual(kinds('1..3'), ['INT', 'DOTDOT', 'INT', 'EOF']);
});

test('a real requires a digit after the dot', () => {
    const real = scan('0.95');
    assert.deepEqual(real.kinds, ['REAL', 'EOF']);
    assert.equal(real.tokens.realValue(0), 0.95);
    assert.deepEqual(kinds('1.x'), ['INT', 'DOT', 'IDENT', 'EOF']);
});

test('a rule identifier is greedy and a lone P is an identifier', () => {
    const result = scan('P.2.1 P P.x');
    assert.deepEqual(result.kinds, ['RULE_ID', 'IDENT', 'IDENT', 'DOT', 'IDENT', 'EOF']);
    assert.equal(result.tokens.lexeme(0), 'P.2.1');
});

test('a compound duration is one token', () => {
    const result = scan('1d12h30m');
    assert.deepEqual(result.kinds, ['DURATION', 'EOF']);
    assert.equal(result.tokens.lexeme(0), '1d12h30m');
});

test('operators follow maximal munch', () => {
    assert.deepEqual(kinds(':: : -> => == = != ! <= < >= > && || .. . + - * / % ~'), [
        'COLONCOLON', 'COLON', 'ARROW', 'FATARROW', 'EQEQ', 'ASSIGN', 'BANGEQ', 'BANG', 'LE', 'LT', 'GE', 'GT', 'AMPAMP', 'PIPEPIPE',
        'DOTDOT', 'DOT', 'PLUS', 'MINUS', 'STAR', 'SLASH', 'PERCENT', 'TILDE', 'EOF']);
    assert.deepEqual(kinds('v<3>= x'), ['IDENT', 'LT', 'INT', 'GE', 'IDENT', 'EOF']);
    assert.deepEqual(kinds('{}()[],;'), ['LBRACE', 'RBRACE', 'LPAREN', 'RPAREN', 'LBRACKET', 'RBRACKET', 'COMMA', 'SEMI', 'EOF']);
});

test('comments are trivia', () => {
    assert.deepEqual(kinds('1 // c\n /* block\n over lines */ 2'), ['INT', 'INT', 'EOF']);
});

test('text escapes are decoded', () => {
    const result = scan('"a\\"b\\n\\t\\r\\\\" ""');
    assert.deepEqual(result.kinds, ['TEXT', 'TEXT', 'EOF']);
    assert.equal(result.tokens.textValue(0), 'a"b\n\t\r\\');
    assert.equal(result.tokens.textValue(1), '');
});

test('positions are one-based and spans end exclusively', () => {
    const { tokens } = scan('a\n  bb');
    assert.deepEqual(tokens.span(0), { line: 1, column: 1, endLine: 1, endColumn: 2 });
    assert.deepEqual(tokens.span(1), { line: 2, column: 3, endLine: 2, endColumn: 5 });
    assert.deepEqual(tokens.span(2), { line: 2, column: 5, endLine: 2, endColumn: 5 });
    assert.equal(tokens.start(1), 4);
    assert.equal(tokens.end(1), 6);
});

test('a carriage return before a line feed does not shift the next line', () => {
    const { tokens } = scan('a\r\nb');
    assert.equal(tokens.line(1), 2);
    assert.equal(tokens.column(1), 1);
});

test('the buffer grows past its initial capacity', () => {
    const result = scan('x '.repeat(500));
    assert.equal(result.tokens.size, 501);
    assert.equal(result.tokens.column(499), 999);
});

test('L001: an unexpected character is one error token', () => {
    const result = scan('a # b');
    assert.deepEqual(result.kinds, ['IDENT', 'ERROR', 'IDENT', 'EOF']);
    assert.deepEqual(result.diagnostics.map(render), ["L001 1:3: unexpected character '#'"]);
});

test('L001: a character outside the basic plane is reported once and takes two columns', () => {
    const result = scan('a \u{1F600} b');
    assert.deepEqual(result.kinds, ['IDENT', 'ERROR', 'IDENT', 'EOF']);
    assert.deepEqual(result.diagnostics.map((d) => d.code), ['L001']);
    assert.equal(result.tokens.column(2), 6);
});

test('L002: an unterminated text literal is marked up to the end of its first line', () => {
    const result = scan('"open\r\nmore');
    assert.deepEqual(result.kinds, ['ERROR', 'EOF']);
    assert.equal(result.diagnostics.length, 1);
    const d = result.diagnostics[0];
    assert.deepEqual([d.code, d.line, d.column, d.endLine, d.endColumn], ['L002', 1, 1, 1, 6]);
    assert.deepEqual(codes('"open'), ['L002']);
    assert.deepEqual(codes('"open\\'), ['L002']);
});

test('L003: an invalid escape is reported at its backslash and the literal survives', () => {
    const result = scan('"a\\qb"');
    assert.deepEqual(result.kinds, ['TEXT', 'EOF']);
    assert.equal(result.tokens.textValue(0), 'ab');
    const d = result.diagnostics[0];
    assert.deepEqual([d.code, d.line, d.column, d.endLine, d.endColumn], ['L003', 1, 3, 1, 5]);
    assert.equal(d.message, "invalid escape '\\q'");
});

test('L004: a malformed duration is one error token', () => {
    const result = scan('3hx');
    assert.deepEqual(result.kinds, ['ERROR', 'EOF']);
    assert.deepEqual(result.diagnostics.map(render), ["L004 1:1: malformed duration literal '3hx'"]);
    assert.deepEqual(codes('3h5'), ['L004']);
});

test('L005: an integer beyond the signed 64-bit range is rejected', () => {
    const max = scan('9223372036854775807 0009223372036854775807');
    assert.deepEqual(max.kinds, ['INT', 'INT', 'EOF']);
    assert.equal(max.tokens.intValue(0), 9223372036854775807n);
    assert.equal(max.tokens.intValue(1), 9223372036854775807n);
    assert.deepEqual(scan('9223372036854775808').kinds, ['ERROR', 'EOF']);
    assert.deepEqual(codes('9223372036854775808'), ['L005']);
    assert.deepEqual(codes('99999999999999999999'), ['L005']);
});

test('L006: an unterminated block comment is marked at its opening', () => {
    const result = scan('1 /* open');
    assert.deepEqual(result.kinds, ['INT', 'EOF']);
    const d = result.diagnostics[0];
    assert.deepEqual([d.code, d.line, d.column, d.endLine, d.endColumn], ['L006', 1, 3, 1, 5]);
});

test('L007 and L008: single ampersand and pipe are stray', () => {
    assert.deepEqual(scan('a & b').kinds, ['IDENT', 'ERROR', 'IDENT', 'EOF']);
    assert.deepEqual(codes('a & b'), ['L007']);
    assert.deepEqual(codes('a | b'), ['L008']);
});

test('the scan resumes after an error and always ends with EOF', () => {
    const result = scan('# 3hx "x\\q" & 1');
    assert.deepEqual(result.kinds, ['ERROR', 'ERROR', 'TEXT', 'ERROR', 'INT', 'EOF']);
    assert.deepEqual(result.diagnostics.map((d) => d.code), ['L001', 'L004', 'L003', 'L007']);
    assert.deepEqual(scan('').kinds, ['EOF']);
});

test('analysis returns the tokens and the diagnostics of the source', () => {
    const clean = analyze('const Int x = 1;');
    assert.equal(clean.tokens.size, 7);
    assert.equal(clean.tokens.kind(0), TokenKind.KW_CONST);
    assert.deepEqual(clean.diagnostics, []);
    assert.equal(clean.declarations.length, 1);
    assert.deepEqual(analyze('const Int x = 3hx;').diagnostics.map((d) => d.code), ['L004', 'P003']);
});

// The units of the plugin lie beside the extension directory; a checkout that holds the extension alone has none, and the test is skipped.
const SAMPLE_DIRECTORIES = [
    path.join(__dirname, '..', '..', 'src', 'test', 'resources', 'alam'),
    path.join(__dirname, '..', '..', 'src', 'main', 'resources', 'alam'),
];
const samples = SAMPLE_DIRECTORIES.filter((directory) => fs.existsSync(directory)).flatMap((directory) =>
    fs.readdirSync(directory).filter((name) => name.endsWith('.alam')).map((name) => path.join(directory, name)));

test('the units shipped with the plugin lex without diagnostics', { skip: samples.length === 0 }, () => {
    for (const file of samples) {
        const result = scan(fs.readFileSync(file, 'utf8'));
        assert.deepEqual(result.diagnostics.map(render), [], file);
        assert.equal(result.kinds.includes('ERROR'), false, file);
    }
});