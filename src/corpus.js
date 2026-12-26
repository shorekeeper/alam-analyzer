'use strict';

/**
 * The units of the definitions directory of a document, analysed together for the features that cross unit borders.
 *
 * The directory is walked in full, subdirectories included, since any unit below it may import any other. The text of a unit is that of its open document when there is one, and that of its file otherwise. The walk is bounded in depth and in number of units; a walk that met a bound, or a file that could not be read, marks the result as not complete, upon which a caller must not conclude that it saw every occurrence.
 *
 * The units are analysed in slices with a pause between them, so a directory of many units does not hold the extension host. A result is held for one generation of {@link module:project} and reused by the requests that only read, and the requests of one generation that arrive while it is being built wait for the same build; a request that is about to edit asks for a build of its own.
 */

const fs = require('node:fs/promises');
const path = require('node:path');
const vscode = require('vscode');
const crossref = require('./lang/crossref');
const project = require('./project');

const UNIT_EXTENSION = '.alam';
const MAX_DEPTH = 8;
const MAX_UNITS = 2000;

/** Longest time the units are analysed before the build yields. */
const SLICE_MS = 12;

/** Whether import paths name files without regard to case on this platform. */
const FOLD = process.platform === 'win32';

/** The result held for reuse, with the directory and the generation it was built for. */
let held = null;

/** The build in flight, with the directory and the generation it was started for. */
let pending = null;

function keyOf(file) {
    return FOLD ? file.toLowerCase() : file;
}

/** Lists the unit files below a directory, in a stable order, and whether the listing is complete. */
async function walk(root) {
    const files = [];
    let complete = true;
    const work = [[root, 0]];
    while (work.length > 0) {
        const [directory, depth] = work.pop();
        let entries;
        try {
            entries = await fs.readdir(directory, { withFileTypes: true });
        } catch {
            complete = false;
            continue;
        }
        for (const entry of entries) {
            if (entry.isDirectory()) {
                if (entry.name.startsWith('.') || entry.name === 'node_modules') {
                    continue;
                }
                if (depth >= MAX_DEPTH) {
                    complete = false;
                } else {
                    work.push([path.join(directory, entry.name), depth + 1]);
                }
            } else if (entry.isFile() && entry.name.endsWith(UNIT_EXTENSION)) {
                if (files.length >= MAX_UNITS) {
                    complete = false;
                } else {
                    files.push(path.join(directory, entry.name));
                }
            }
        }
    }
    return { files: files.sort(), complete };
}

async function build(root) {
    const listed = await walk(root);
    let complete = listed.complete;
    const open = new Map();
    for (const document of vscode.workspace.textDocuments) {
        if (document.uri.scheme === 'file') {
            open.set(keyOf(document.uri.fsPath), document.getText());
        }
    }
    const sources = [];
    for (const file of listed.files) {
        let text = open.get(keyOf(file));
        if (text === undefined) {
            try {
                text = (await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, '');
            } catch {
                complete = false;
                continue;
            }
        }
        sources.push({ file, origin: path.relative(root, file).split(path.sep).join('/'), text });
    }
    const analyzeOne = crossref.analyzer(sources, FOLD);
    const units = [];
    let started = Date.now();
    for (const source of sources) {
        units.push(analyzeOne(source));
        if (Date.now() - started >= SLICE_MS) {
            // The rest waits for a later turn of the event loop, so requests of the editor are served between slices.
            await new Promise((resolve) => setImmediate(resolve));
            started = Date.now();
        }
    }
    return { units, complete };
}

/**
 * Collects and analyses the units of the definitions directory of a document.
 *
 * @param {vscode.TextDocument} document the document
 * @param {boolean} fresh whether neither a held result nor a build in flight may be used
 * @returns {Promise<{units: Array<object>, complete: boolean, file: string}|null>} the units, whether every unit of the directory is among them, and the file the unit of the document is held under; null when the document is no unit of a directory that can be read
 */
async function collect(document, fresh) {
    if (document.uri.scheme !== 'file') {
        return null;
    }
    const root = keyOf(project.definitionsRoot(document));
    const generation = project.generation();
    let corpus;
    let shared = true;
    if (!fresh && held !== null && held.root === root && held.generation === generation) {
        corpus = held.corpus;
    } else if (!fresh && pending !== null && pending.root === root && pending.generation === generation) {
        corpus = await pending.promise;
    } else {
        shared = false;
        const started = { root, generation, promise: build(project.definitionsRoot(document)) };
        pending = started;
        try {
            corpus = await started.promise;
        } finally {
            if (pending === started) {
                pending = null;
            }
        }
        held = { root, generation, corpus };
    }
    const self = corpus.units.find((unit) => keyOf(unit.file) === keyOf(document.uri.fsPath));
    if (self === undefined) {
        return null;
    }
    // Positions of the request address the live text; a shared result built over another text is built again.
    if (shared && self.text !== document.getText()) {
        return collect(document, true);
    }
    return self.text === document.getText() ? { units: corpus.units, complete: corpus.complete, file: self.file } : null;
}

module.exports = { collect, FOLD };