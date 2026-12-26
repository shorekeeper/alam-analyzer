'use strict';

/**
 * Liveness protocol between running extension hosts and the install script.
 *
 * The protocol lives in one state directory shared by every window of one user. A host that activated a packaged build publishes a record under 'hosts/<pid>.json' and retracts it on deactivation. The install script writes the identifier of the build it installed into 'reload.signal'; a host that observes the signal change to an identifier other than its own asks for a window reload.
 *
 * A host reacts only to a change it observes while running, never to the content it finds at activation. A window whose reload did not pick up the signalled build therefore stays as it is and cannot enter a reload cycle.
 *
 * The module does not depend on the editor API and performs asynchronous I/O only.
 */

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

/** Build identifier of an extension that runs from its source tree, where no integrity manifest exists. */
const SOURCE_BUILD = 'source';

/** Name of the integrity manifest inside an installed package. */
const INTEGRITY_FILE = 'integrity.json';

/** Name of the signal file inside the state directory. */
const SIGNAL_FILE = 'reload.signal';

/** Name of the host-record directory inside the state directory. */
const HOSTS_DIR = 'hosts';

const BUILD_ID = /^[0-9a-f]{64}$/;

/**
 * Returns the state directory of the current user.
 *
 * @returns {string} the absolute path; the directory may not exist
 */
function defaultStateDir() {
    return path.join(os.homedir(), '.alam-analyzer');
}

/**
 * Reads the build identifier of an extension installation.
 *
 * @param {string} extensionPath root directory of the extension
 * @returns {Promise<string>} the identifier from the integrity manifest, or {@link SOURCE_BUILD} when the manifest is absent or malformed
 */
async function readBuild(extensionPath) {
    try {
        const manifest = JSON.parse(await fs.readFile(path.join(extensionPath, INTEGRITY_FILE), 'utf8'));
        return typeof manifest.build === 'string' && BUILD_ID.test(manifest.build) ? manifest.build : SOURCE_BUILD;
    } catch {
        return SOURCE_BUILD;
    }
}

/**
 * Reads the signalled build identifier.
 *
 * @param {string} stateDir the state directory
 * @returns {Promise<string|null>} the trimmed content of the signal file, or null when the file is absent, unreadable, or blank
 */
async function readSignal(stateDir) {
    try {
        const text = (await fs.readFile(path.join(stateDir, SIGNAL_FILE), 'utf8')).trim();
        return text.length === 0 ? null : text;
    } catch {
        return null;
    }
}

/**
 * Publishes the record of the current host process.
 *
 * @param {string} stateDir the state directory
 * @param {{build: string, version: string}} identity build identifier and manifest version of the running extension
 * @returns {Promise<string>} the path of the record, to be passed to {@link retractHost}
 */
async function publishHost(stateDir, identity) {
    const directory = path.join(stateDir, HOSTS_DIR);
    await fs.mkdir(directory, { recursive: true });
    const file = path.join(directory, process.pid + '.json');
    const record = { pid: process.pid, build: identity.build, version: identity.version, activatedAt: new Date().toISOString() };
    // The record is written beside its final path and renamed into place, so the install script never parses a half-written file.
    const staged = file + '.tmp';
    await fs.writeFile(staged, JSON.stringify(record), 'utf8');
    await fs.rename(staged, file);
    return file;
}

/**
 * Removes a host record. A record that is already gone is not an error.
 *
 * @param {string} file the path returned by {@link publishHost}
 * @returns {Promise<void>}
 */
async function retractHost(file) {
    await fs.rm(file, { force: true });
}

/**
 * Watches the signal file by polling its content.
 *
 * The first read establishes the baseline and never invokes the callback. Each later change of content invokes the callback once when the content names a build other than the given one. Polling is used instead of a file-system watcher because the file may not exist yet and its directory may be created later.
 *
 * @param {{stateDir: string, build: string, intervalMs: number, onStale: function(string): void}} options the state directory, the build of the running host, the polling period, and the callback receiving the signalled build
 * @returns {{dispose: function(): void}} a handle that stops the polling
 */
function watchSignal(options) {
    let baseline = null;
    let primed = false;
    let busy = false;

    const tick = async () => {
        if (busy) {
            return;
        }
        busy = true;
        try {
            const seen = await readSignal(options.stateDir);
            if (!primed) {
                primed = true;
                baseline = seen;
                return;
            }
            if (seen !== baseline) {
                baseline = seen;
                if (seen !== null && seen !== options.build) {
                    options.onStale(seen);
                }
            }
        } finally {
            busy = false;
        }
    };

    const timer = setInterval(tick, options.intervalMs);
    // The timer must not keep a host process alive by itself.
    timer.unref();
    void tick();
    return { dispose: () => clearInterval(timer) };
}

module.exports = {
    SOURCE_BUILD,
    INTEGRITY_FILE,
    SIGNAL_FILE,
    HOSTS_DIR,
    defaultStateDir,
    readBuild,
    readSignal,
    publishHost,
    retractHost,
    watchSignal,
};