'use strict';

/**
 * The files a unit depends on: imported sources, the other units of its definitions directory, and the rule file, the layout file, and the configuration of the plugin.
 *
 * Analysis is synchronous, file access is not. The module therefore keeps the text of every file and the listing of every directory it was asked for: what is not held yet is reported as not known, read in the background, and announced through the change event once it arrived, upon which the units are analysed again. The live text of an open document takes precedence over the file, so an unsaved library is seen as it is being edited. A file watcher drops a held text when its file changes; a directory outside the workspace folders is watched by itself from the first time a file of it is asked for, since the watcher of the workspace does not reach it. A document that closes has its file read again, so what was saved or discarded in it is seen whether or not a watcher reports it.
 *
 * The definitions directory of a unit is the directory import paths are relative to: the configured one when the unit lies inside it, otherwise the nearest ancestor directory named 'alam', otherwise the directory of the unit. The data directory is the configured one, or the first ancestor of the definitions directory, up to the workspace folder, whose rule file holds a rule; the layout file and the configuration are read from the same directory. The rule file and the layout file carry the names the configuration of that directory gives them under 'rules.file' and 'layouts.file', and the default names otherwise.
 *
 * Layouts depend on every unit of the definitions directory, since any of them may stamp layouts. The other units are analysed for what they stamp, and the result is held per unit for one generation.
 *
 * The generation counter grows with every change that can alter an analysis result: a held text, an open document, the configuration.
 *
 * The data directory is set from the editor through {@link chooseDataDirectory}, which stores it in the workspace settings.
 */

const fs = require('node:fs/promises');
const path = require('node:path');
const vscode = require('vscode');
const { analyze } = require('./lang/analyze');
const layoutFile = require('./lang/layouts');
const policy = require('./lang/policy');
const rulebook = require('./lang/rulebook');
const yaml = require('./lang/yaml');

const LANGUAGE_ID = 'alam';
const UNIT_EXTENSION = '.alam';
const RULES_FILE = 'rules.yml';
const LAYOUTS_FILE = 'layouts.yml';
const CONFIG_FILE = 'config.yml';
const DEFINITIONS_NAME = 'alam';

/** Text of each file asked for, by path key; null for a file that cannot be read. */
const disk = new Map();
/** Path keys of the reads in flight. */
const reading = new Set();
/** Path keys whose file changed while its read was in flight; the result of that read is discarded. */
const stale = new Set();
/** Parsed content of each data file, with the text it was parsed from. */
const parsed = new Map();
/** File names of each directory asked for, by path key. */
const listings = new Map();
/** Path keys of the listings in flight. */
const listing = new Set();
/** Layout contribution of each unit analysed as a sibling, with the text and the generation it was computed for. */
const stamps = new Map();

const changed = new vscode.EventEmitter();
let current = 0;

/** Returns the key a file is held under: paths differ only by case name the same file on Windows. */
function keyOf(file) {
    return process.platform === 'win32' ? file.toLowerCase() : file;
}

function touch() {
    current++;
    changed.fire();
}

/** Watchers of the directories outside the workspace folders that files were asked from, by path key. */
const outside = new Map();

/** Drops what is held of a file that changed, appeared, or went, together with the listing of its directory. */
function forget(uri) {
    const key = keyOf(uri.fsPath);
    if (reading.has(key)) {
        stale.add(key);
    }
    disk.delete(key);
    // The file may have appeared or gone; the listing of its directory is read again when it is next asked for.
    listings.delete(keyOf(path.dirname(uri.fsPath)));
    touch();
}

/** Starts watching a directory the watcher of the workspace does not reach; a directory inside a workspace folder, or one already watched, is left alone. */
function observe(directory) {
    const key = keyOf(directory);
    if (outside.has(key)) {
        return;
    }
    const covered = (vscode.workspace.workspaceFolders ?? []).some((folder) => folder.uri.scheme === 'file'
        && (keyOf(folder.uri.fsPath) === key || inside(folder.uri.fsPath, directory)));
    if (covered) {
        return;
    }
    try {
        const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(directory), '*.{alam,yml,yaml}'));
        watcher.onDidChange(forget);
        watcher.onDidCreate(forget);
        watcher.onDidDelete(forget);
        outside.set(key, watcher);
    } catch {
        // A directory that cannot be watched is still read; its files are then seen again only when a document of them closes.
    }
}

/** Returns the text of a file: a string, null when the file cannot be read, undefined when it is not known yet. */
function textOf(file) {
    const key = keyOf(file);
    for (const document of vscode.workspace.textDocuments) {
        if (document.uri.scheme === 'file' && keyOf(document.uri.fsPath) === key) {
            return document.getText();
        }
    }
    if (disk.has(key)) {
        return disk.get(key);
    }
    if (!reading.has(key)) {
        reading.add(key);
        observe(path.dirname(file));
        fs.readFile(file, 'utf8').then((text) => text.replace(/^\uFEFF/, ''), () => null).then((text) => {
            reading.delete(key);
            if (!stale.delete(key)) {
                disk.set(key, text);
            }
            touch();
        });
    }
    return undefined;
}

/** Returns the file names of a directory; an empty list for a directory that cannot be read, undefined while the listing is not known yet. */
function namesIn(directory) {
    const key = keyOf(directory);
    if (listings.has(key)) {
        return listings.get(key);
    }
    if (!listing.has(key)) {
        listing.add(key);
        observe(directory);
        fs.readdir(directory).then((names) => names, () => []).then((names) => {
            listing.delete(key);
            listings.set(key, names);
            touch();
        });
    }
    return undefined;
}

/** Returns the parsed content of a data file, parsing again only when its text changed. */
function parsedOf(file, text, read) {
    const key = keyOf(file);
    const held = parsed.get(key);
    if (held !== undefined && held.text === text) {
        return held.value;
    }
    const value = read(text);
    parsed.set(key, { text, value });
    return value;
}

function inside(directory, file) {
    const relative = path.relative(directory, file);
    return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/** Resolves a configured directory against the workspace folder of a document; null when nothing is configured or nothing can be resolved. */
function resolveSetting(document, value) {
    if (value === '') {
        return null;
    }
    if (path.isAbsolute(value)) {
        return path.normalize(value);
    }
    const folder = vscode.workspace.getWorkspaceFolder(document.uri);
    return folder === undefined ? null : path.join(folder.uri.fsPath, value);
}

/**
 * Returns the definitions directory of a unit: the directory its import paths are relative to.
 *
 * @param {{uri: vscode.Uri}} document the document, or the address of a unit that is not open
 * @returns {string} the absolute path of the directory
 */
function definitionsRoot(document) {
    const file = document.uri.fsPath;
    const configured = resolveSetting(document, vscode.workspace.getConfiguration('alamAnalyzer').get('workspace.definitionsDirectory', ''));
    if (configured !== null && inside(configured, file)) {
        return configured;
    }
    let directory = path.dirname(file);
    for (;;) {
        if (path.basename(directory).toLowerCase() === DEFINITIONS_NAME) {
            return directory;
        }
        const parent = path.dirname(directory);
        if (parent === directory) {
            return path.dirname(file);
        }
        directory = parent;
    }
}

/** Reads the names a configuration gives the rule file and the layout file; the default names where it gives none. */
function readDataFiles(text) {
    const root = yaml.parse(text);
    const named = (section, fallback) => {
        const held = root instanceof Map ? root.get(section) : null;
        const value = held instanceof Map ? held.get('file') : null;
        return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback;
    };
    return { rules: named('rules', RULES_FILE), layouts: named('layouts', LAYOUTS_FILE) };
}

/** Returns the names of the rule file and of the layout file of a data directory; undefined while its configuration is not known yet. */
function dataFilesOf(directory) {
    const file = path.join(directory, CONFIG_FILE);
    const text = textOf(file);
    if (text === undefined) {
        return undefined;
    }
    // The configuration is parsed for the policy under its own path; the names are held under a key of their own.
    return text === null ? { rules: RULES_FILE, layouts: LAYOUTS_FILE } : parsedOf(file + '|files', text, readDataFiles);
}

/** Finds the data directory of a unit and reads its rule registry; null when there is none or it is not known yet. */
function dataOf(document, root) {
    const candidates = [];
    const configured = resolveSetting(document, vscode.workspace.getConfiguration('alamAnalyzer').get('workspace.dataDirectory', ''));
    if (configured !== null) {
        candidates.push(configured);
    } else {
        const folder = vscode.workspace.getWorkspaceFolder(document.uri);
        let directory = path.dirname(root);
        for (;;) {
            candidates.push(directory);
            const parent = path.dirname(directory);
            if (parent === directory || folder === undefined || !inside(folder.uri.fsPath, directory)) {
                break;
            }
            directory = parent;
        }
    }
    for (const directory of candidates) {
        const names = dataFilesOf(directory);
        if (names === undefined) {
            return null;
        }
        const file = path.join(directory, names.rules);
        const text = textOf(file);
        if (text === undefined) {
            // Not known yet; the change event follows the read and the directory is looked up again.
            return null;
        }
        if (text !== null) {
            const rules = parsedOf(file, text, rulebook.read);
            // A file of that name without a rule is some other file; taking it for the registry would reject every citation.
            if (rules.size > 0) {
                return { directory, rules, rulesFile: file, layoutsFile: path.join(directory, names.layouts) };
            }
        }
    }
    return null;
}

/** Returns the layout contributions of the other units of a definitions directory, or null while they are not all known. */
function siblingsOf(document, root, base) {
    const names = namesIn(root);
    if (names === undefined) {
        return null;
    }
    const self = keyOf(document.uri.fsPath);
    const out = [];
    for (const name of names) {
        const file = path.join(root, name);
        const key = keyOf(file);
        if (!name.endsWith(UNIT_EXTENSION) || key === self) {
            continue;
        }
        const text = textOf(file);
        if (text === undefined) {
            return null;
        }
        if (text === null) {
            continue;
        }
        let held = stamps.get(key);
        if (held === undefined || held.text !== text || held.generation !== current) {
            let stamped;
            try {
                stamped = analyze(text, { ...base, origin: name }).stamped;
            } catch {
                // Analysis is total by contract; should it fault on a sibling, what the sibling stamps is not known, and the unit in hand is still analysed.
                stamped = { layouts: [], certain: false };
            }
            held = { text, generation: current, stamped };
            stamps.set(key, held);
        }
        out.push({ name, layouts: held.stamped.layouts, certain: held.stamped.certain });
    }
    return out;
}

/**
 * Returns the analysis context of a document.
 *
 * @param {{uri: vscode.Uri}} document the document, or the address of a unit that is not open
 * @returns {object} the context as the analysis entry point takes it; empty for a document that is not a file
 */
function contextOf(document) {
    if (document.uri.scheme !== 'file') {
        return {};
    }
    const root = definitionsRoot(document);
    const load = (imported) => {
        const file = path.join(root, imported);
        const text = textOf(file);
        if (text === undefined || text === null) {
            return text;
        }
        return { text, file };
    };
    const data = dataOf(document, root);
    const context = {
        origin: path.relative(root, document.uri.fsPath).split(path.sep).join('/'),
        load,
        rules: data === null ? null : data.rules,
    };
    if (data === null) {
        return context;
    }
    context.files = { rules: data.rulesFile, layouts: data.layoutsFile, layoutLines: new Map() };
    // A file that is absent is provisioned by the plugin from its defaults, which are not known here; its checks are left out.
    const configFile = path.join(data.directory, CONFIG_FILE);
    const configText = textOf(configFile);
    if (typeof configText === 'string') {
        context.policy = parsedOf(configFile, configText, (text) => policy.read(yaml.parse(text)));
    }
    const layoutsFile = data.layoutsFile;
    const layoutsText = textOf(layoutsFile);
    if (typeof layoutsText === 'string') {
        context.layouts = parsedOf(layoutsFile, layoutsText, (text) => layoutFile.readFile(yaml.parse(text)));
        // The definitions are held under the path of the file; the lines of their keys under a key of their own.
        context.files.layoutLines = parsedOf(layoutsFile + '|lines', layoutsText, layoutFile.keyLines);
        context.siblings = siblingsOf(document, root, { load, rules: data.rules });
    }
    return context;
}

/**
 * Asks for the directory that holds the rule file and stores it as the data directory of the workspace.
 *
 * A directory is accepted only when its rule file holds at least one rule, so a wrong choice cannot silently switch the citation check off. In a workspace of one folder the directory is stored relative to that folder, which keeps the setting valid in another checkout; in a workspace of several folders a relative path would resolve differently per folder, so the absolute path is stored.
 *
 * @returns {Promise<void>}
 */
async function chooseDataDirectory() {
    const folders = vscode.workspace.workspaceFolders ?? [];
    if (folders.length === 0) {
        // Without a folder there are no workspace settings to store the directory in.
        void vscode.window.showErrorMessage(vscode.l10n.t('Open a folder before setting the data directory.'));
        return;
    }
    const picked = await vscode.window.showOpenDialog({
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
        defaultUri: folders[0].uri,
        title: vscode.l10n.t('Select the directory that holds rules.yml'),
        openLabel: vscode.l10n.t('Select'),
    });
    if (picked === undefined || picked.length === 0) {
        return;
    }
    const directory = picked[0].fsPath;
    const text = await fs.readFile(path.join(directory, RULES_FILE), 'utf8').catch(() => null);
    const count = text === null ? 0 : rulebook.read(text.replace(/^\uFEFF/, '')).size;
    if (count === 0) {
        void vscode.window.showErrorMessage(vscode.l10n.t('{0} holds no rules.yml with rules; the data directory is unchanged.', directory));
        return;
    }
    let value = directory;
    if (folders.length === 1) {
        // A directory on another drive has no relative form; the computed path is absolute then and the chosen one is kept.
        const relative = path.relative(folders[0].uri.fsPath, directory);
        if (!path.isAbsolute(relative)) {
            value = relative === '' ? '.' : relative.split(path.sep).join('/');
        }
    }
    await vscode.workspace.getConfiguration('alamAnalyzer').update('workspace.dataDirectory', value, vscode.ConfigurationTarget.Workspace);
    void vscode.window.showInformationMessage(vscode.l10n.t('Data directory set to {0}; rules read: {1}.', value, count));
}

/** Returns the generation counter. */
function generation() {
    return current;
}

function relevant(document) {
    // The data files carry configured names, so any YAML document may be one of them.
    return document.languageId === LANGUAGE_ID || /\.ya?ml$/i.test(document.uri.fsPath);
}

/**
 * Starts tracking of files, documents, and configuration.
 *
 * @param {vscode.ExtensionContext} context the extension context, which owns the registrations
 * @returns {void}
 */
function register(context) {
    const watcher = vscode.workspace.createFileSystemWatcher('**/*.{alam,yml,yaml}');
    context.subscriptions.push(
        changed,
        watcher,
        {
            dispose: () => {
                for (const held of outside.values()) {
                    held.dispose();
                }
                outside.clear();
            },
        },
        watcher.onDidChange(forget),
        watcher.onDidCreate(forget),
        watcher.onDidDelete(forget),
        vscode.workspace.onDidChangeTextDocument((event) => {
            if (event.document.languageId === LANGUAGE_ID) {
                // Diagnostic publication follows edits of units by itself; only the held analyses have to lapse.
                current++;
            } else if (relevant(event.document)) {
                touch();
            }
        }),
        vscode.workspace.onDidOpenTextDocument((document) => {
            if (relevant(document)) {
                touch();
            }
        }),
        vscode.workspace.onDidCloseTextDocument((document) => {
            if (relevant(document) && document.uri.scheme === 'file') {
                // The held text predates whatever the document saved or discarded; the file is read again.
                forget(document.uri);
            } else if (relevant(document)) {
                touch();
            }
        }),
        vscode.workspace.onDidChangeConfiguration((event) => {
            if (event.affectsConfiguration('alamAnalyzer.workspace')) {
                touch();
            }
        }));
}

module.exports = { register, contextOf, definitionsRoot, textOf, generation, chooseDataDirectory, onDidChange: changed.event };