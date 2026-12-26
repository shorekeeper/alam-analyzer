'use strict';

// Holds the extension manifest, its localisation bundles, and the sources in agreement: every path the manifest names exists, every placeholder and every localised message has an entry in each bundle, and every contributed command is registered.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const LOCALES = ['ru', 'uk'];

const readText = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');
const readJson = (relative) => JSON.parse(readText(relative));
const exists = (relative) => fs.existsSync(path.join(root, relative));

const manifest = readJson('package.json');

function sourceFiles() {
    return fs.readdirSync(path.join(root, 'src')).filter((name) => name.endsWith('.js')).map((name) => 'src/' + name);
}

test('every path named by the manifest exists', () => {
    assert.ok(exists(manifest.main), manifest.main);
    for (const language of manifest.contributes.languages) {
        assert.ok(exists(language.configuration), language.configuration);
    }
    for (const grammar of manifest.contributes.grammars) {
        assert.ok(exists(grammar.path), grammar.path);
        assert.equal(readJson(grammar.path).scopeName, grammar.scopeName);
    }
    assert.ok(exists(manifest.l10n), manifest.l10n);
});

test('every manifest placeholder resolves in every bundle', () => {
    const placeholders = [...readText('package.json').matchAll(/"%([^%"]+)%"/g)].map((m) => m[1]);
    assert.ok(placeholders.length > 0);
    for (const bundle of ['package.nls.json', ...LOCALES.map((locale) => 'package.nls.' + locale + '.json')]) {
        const entries = readJson(bundle);
        for (const key of placeholders) {
            assert.equal(typeof entries[key], 'string', bundle + ' lacks ' + key);
        }
    }
});

test('every localised message has an entry in every bundle', () => {
    const messages = new Set();
    for (const file of sourceFiles()) {
        for (const m of readText(file).matchAll(/l10n\.t\(\s*'((?:[^'\\]|\\.)*)'/g)) {
            messages.add(m[1]);
        }
    }
    assert.ok(messages.size > 0);
    for (const locale of LOCALES) {
        const bundle = readJson('l10n/bundle.l10n.' + locale + '.json');
        for (const message of messages) {
            assert.equal(typeof bundle[message], 'string', locale + ' lacks "' + message + '"');
        }
    }
});

test('every contributed command is registered by the entry point', () => {
    const entry = readText(manifest.main);
    for (const command of manifest.contributes.commands) {
        assert.ok(entry.includes("registerCommand('" + command.command + "'"), command.command);
    }
});

test('every configuration key read by the sources is contributed', () => {
    const properties = manifest.contributes.configuration.properties;
    for (const file of sourceFiles()) {
        for (const m of readText(file).matchAll(/getConfiguration\('([^']+)'\)\.get\('([^']+)'/g)) {
            assert.ok(Object.hasOwn(properties, m[1] + '.' + m[2]), m[1] + '.' + m[2]);
        }
    }
});