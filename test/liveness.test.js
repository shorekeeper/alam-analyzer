'use strict';

// Exercises the liveness protocol against a temporary state directory: build identification, host records, and the reaction of the signal watch to changes of the signal file.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');

const liveness = require('../src/liveness');

const BUILD_A = 'a'.repeat(64);
const BUILD_B = 'b'.repeat(64);

async function temporaryDirectory() {
    return fs.mkdtemp(path.join(os.tmpdir(), 'alam-analyzer-'));
}

test('an installation without an integrity manifest is a source build', async () => {
    const dir = await temporaryDirectory();
    assert.equal(await liveness.readBuild(dir), liveness.SOURCE_BUILD);
    await fs.writeFile(path.join(dir, liveness.INTEGRITY_FILE), '{ "build": "short" }');
    assert.equal(await liveness.readBuild(dir), liveness.SOURCE_BUILD);
});

test('the build identifier is read from the integrity manifest', async () => {
    const dir = await temporaryDirectory();
    await fs.writeFile(path.join(dir, liveness.INTEGRITY_FILE), JSON.stringify({ build: BUILD_A, files: {} }));
    assert.equal(await liveness.readBuild(dir), BUILD_A);
});

test('a host record is published under the process id and retracted', async () => {
    const dir = await temporaryDirectory();
    const file = await liveness.publishHost(dir, { build: BUILD_A, version: '0.1.0' });
    assert.equal(path.basename(file), process.pid + '.json');
    const record = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.equal(record.pid, process.pid);
    assert.equal(record.build, BUILD_A);
    assert.equal(record.version, '0.1.0');
    await liveness.retractHost(file);
    await liveness.retractHost(file);
    await assert.rejects(fs.access(file));
});

test('an absent or blank signal reads as null', async () => {
    const dir = await temporaryDirectory();
    assert.equal(await liveness.readSignal(dir), null);
    await fs.writeFile(path.join(dir, liveness.SIGNAL_FILE), '  \n');
    assert.equal(await liveness.readSignal(dir), null);
});

test('a change to another build reaches the callback once; a change to the own build does not', async () => {
    const dir = await temporaryDirectory();
    const signal = path.join(dir, liveness.SIGNAL_FILE);
    await fs.writeFile(signal, BUILD_A);
    const seen = [];
    const watch = liveness.watchSignal({ stateDir: dir, build: BUILD_A, intervalMs: 20, onStale: (build) => seen.push(build) });
    try {
        await sleep(150);
        await fs.writeFile(signal, BUILD_B);
        await sleep(250);
        await fs.writeFile(signal, BUILD_A);
        await sleep(250);
    } finally {
        watch.dispose();
    }
    assert.deepEqual(seen, [BUILD_B]);
});

test('the content found at start never reaches the callback', async () => {
    const dir = await temporaryDirectory();
    await fs.writeFile(path.join(dir, liveness.SIGNAL_FILE), BUILD_B);
    const seen = [];
    const watch = liveness.watchSignal({ stateDir: dir, build: BUILD_A, intervalMs: 20, onStale: (build) => seen.push(build) });
    try {
        await sleep(250);
    } finally {
        watch.dispose();
    }
    assert.deepEqual(seen, []);
});