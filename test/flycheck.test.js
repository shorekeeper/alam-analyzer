'use strict';

// Exercises the comparison with the server compiler: reading its report, matching by position and by code, and which unmatched diagnostics count as divergences.

const test = require('node:test');
const assert = require('node:assert/strict');

const { parseReport, compare } = require('../src/lang/flycheck');

const diag = (code, line, column, severity = 'error', message = 'm') => ({ severity, code, line, column, endLine: line, endColumn: column + 1, message });
const own = (diagnostics, imports = []) => ({ diagnostics, imports });
const shown = (found) => found.map((d) => d.side + ' ' + d.code + ' ' + d.line + ':' + d.column);

test('the report of the server compiler is read', () => {
    const text = 'noise\n{"units":[{"origin":"a.alam","read":true,"ok":false,"diagnostics":[{"severity":"error","code":"P003","line":1,"column":15,"message":"x"},{"code":7}]}]}\n';
    const unit = parseReport(text).get('a.alam');
    assert.deepEqual([unit.read, unit.ok, unit.diagnostics.map((d) => d.code)], [true, false, ['P003']]);
    for (const bad of ['', 'x', '{"units":3}', '{"units":[{"origin":1,"diagnostics":[]}]}', '[]']) {
        assert.equal(parseReport(bad), null, bad);
    }
});

test('diagnostics that agree by code and position are no divergence', () => {
    const server = { ok: false, diagnostics: [diag('E003', 2, 5), diag('W003', 0, 0, 'warning')] };
    assert.deepEqual(compare(server, own([diag('E003', 2, 5), diag('W003', 1, 12, 'warning'), diag('A004', 3, 1, 'warning')])), []);
});

test('a server diagnostic the analyzer lacks is a divergence', () => {
    const server = { ok: false, diagnostics: [diag('E003', 2, 5), diag('R001', 0, 0)] };
    assert.deepEqual(shown(compare(server, own([diag('E003', 2, 6)]))), ['server E003 2:5', 'server R001 0:0']);
    // A positioned diagnostic is matched before one without a position can take its partner.
    const both = { ok: false, diagnostics: [diag('E001', 0, 0), diag('E001', 4, 1)] };
    assert.deepEqual(shown(compare(both, own([diag('E001', 4, 1)]))), ['server E001 0:0']);
});

test('an analyzer error is a divergence only when the server accepts the unit', () => {
    const errors = own([diag('E001', 1, 1), diag('A001', 2, 1), diag('R012', 3, 1), diag('R009', 4, 1, 'error', "rule 'r': lacks x of layout '::k'")]);
    assert.deepEqual(shown(compare({ ok: true, diagnostics: [] }, errors)), ['analyzer E001 1:1']);
    assert.deepEqual(shown(compare({ ok: false, diagnostics: [diag('E003', 9, 9)] }, errors)), ['server E003 9:9']);
    assert.deepEqual(compare({ ok: true, diagnostics: [] }, own([diag('W007', 1, 1, 'warning')])), []);
});

test('a unit with imports is compared by code alone', () => {
    const imports = [{}];
    const server = { ok: false, diagnostics: [diag('W005', 6, 1, 'warning', 'lib/a.alam: automaton'), diag('P003', 1, 15, 'error', 'lib/a.alam: expected'), diag('E001', 7, 3)] };
    const mine = own([diag('W005', 1, 1, 'warning'), diag('A003', 1, 1), diag('E001', 2, 9)], imports);
    assert.deepEqual(compare(server, mine), []);
    assert.deepEqual(shown(compare(server, own([diag('W005', 1, 1, 'warning'), diag('E001', 2, 9)], imports))), ['server P003 0:0']);
});