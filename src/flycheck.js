'use strict';

/**
 * The server compiler run over a unit, and its diagnostics compared with those of the analyzer.
 *
 * The compiler is the one of the plugin, started as a Java process from the argument file the Gradle task 'alamCheckClasspath' writes. A run plans the unit as its file stands on disk and compares the result, through {@link module:lang/flycheck}, with the analysis of the same text made without layouts, since the run assembles none. Only divergences are published, under a collection of their own, and they are withdrawn when the document changes. Every run writes both sets of diagnostics and the divergences to a report channel, and a run started by command names its outcome in a notification. A run starts on command, and on save when the setting asks for it; a run on save stays silent about what keeps it from starting.
 */

const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const vscode = require('vscode');
const { analyze } = require('./lang/analyze');
const flycheck = require('./lang/flycheck');
const project = require('./project');

const LANGUAGE_ID = 'alam';
const MAIN_CLASS = 'org.synergyst.minutiae.tool.AlamCheck';
const ARGUMENT_FILE = path.join('build', 'alam-check.args');
const CONFIG_FILE = 'config.yml';
const TIMEOUT_MS = 30000;

/** How many directories above the workspace folder are searched for the argument file. */
const SEARCH_DEPTH = 4;

let collection = null;
let log = null;
let report = null;

/** Number of the latest run per document; an earlier run that ends later is discarded. */
const runs = new Map();

async function exists(file) {
    try {
        await fs.access(file);
        return true;
    } catch {
        return false;
    }
}

/** Finds the argument file: the configured one, or the default one in the workspace folder of the document or in a directory above it. Returns the path and whether it exists. */
async function argumentFile(document) {
    const folder = vscode.workspace.getWorkspaceFolder(document.uri);
    const base = folder === undefined ? path.dirname(document.uri.fsPath) : folder.uri.fsPath;
    const configured = vscode.workspace.getConfiguration('alamAnalyzer').get('server.argumentFile', '');
    if (configured !== '') {
        const file = path.isAbsolute(configured) ? configured : path.join(base, configured);
        return { file, found: await exists(file) };
    }
    let directory = base;
    for (let i = 0; i < SEARCH_DEPTH; i++) {
        const file = path.join(directory, ARGUMENT_FILE);
        if (await exists(file)) {
            return { file, found: true };
        }
        const parent = path.dirname(directory);
        if (parent === directory) {
            break;
        }
        directory = parent;
    }
    return { file: ARGUMENT_FILE, found: false };
}

function execute(command, args) {
    return new Promise((resolve, reject) => {
        execFile(command, args, { timeout: TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, windowsHide: true, encoding: 'utf8' }, (error, stdout, stderr) => {
            // The compiler exits with zero whatever it finds; any other end is a failure of the run.
            if (error) {
                reject(new Error(String(stderr).trim().split('\n').pop() || error.message));
            } else {
                resolve(stdout);
            }
        });
    });
}

/** Writes what a run compared to the report channel: both sets of diagnostics and the divergences. The report is a technical log and is not localised. */
function writeReport(origin, unit, own, found) {
    const line = (d) => d.code + ' ' + d.line + ':' + d.column + ' ' + d.message;
    report.clear();
    report.appendLine(origin + ': the server ' + (unit.ok ? 'accepts' : 'rejects') + ' the unit. Layouts are not assembled by the run, so findings against layouts are not compared.');
    report.appendLine('');
    report.appendLine('server compiler, ' + unit.diagnostics.length + ' diagnostic(s):');
    unit.diagnostics.forEach((d) => report.appendLine('  ' + line(d)));
    report.appendLine('');
    report.appendLine('analyzer without layouts, ' + own.diagnostics.length + ' diagnostic(s):');
    own.diagnostics.forEach((d) => report.appendLine('  ' + line(d)));
    report.appendLine('');
    report.appendLine('divergences, ' + found.length + ':');
    found.forEach((d) => report.appendLine('  ' + d.side + ': ' + line(d)));
}

function toDiagnostic(divergence) {
    const line = Math.max(0, divergence.line - 1);
    const column = Math.max(0, divergence.column - 1);
    const message = divergence.side === 'server'
        ? vscode.l10n.t('The server compiler reports {0}, the analyzer does not: {1}', divergence.code, divergence.message)
        : vscode.l10n.t('The analyzer reports {0}, the server compiler accepts the unit: {1}', divergence.code, divergence.message);
    const out = new vscode.Diagnostic(new vscode.Range(line, column, line, column + 1), message, vscode.DiagnosticSeverity.Warning);
    out.source = 'alam (server)';
    out.code = divergence.code;
    return out;
}

/**
 * Runs the server compiler over a document and publishes the divergences.
 *
 * @param {vscode.TextDocument|undefined} document the document; the one of the active editor when absent
 * @param {boolean} quiet whether what keeps the run from starting is passed over in silence
 * @returns {Promise<void>}
 */
async function check(document, quiet) {
    const target = document ?? vscode.window.activeTextEditor?.document;
    const refuse = (message) => {
        if (!quiet) {
            void vscode.window.showWarningMessage(message);
        }
    };
    if (target === undefined || target.languageId !== LANGUAGE_ID || target.uri.scheme !== 'file') {
        refuse(vscode.l10n.t('Open a saved ALAM unit to check it with the server compiler.'));
        return;
    }
    const root = project.definitionsRoot(target);
    const origin = path.relative(root, target.uri.fsPath).split(path.sep).join('/');
    if (origin.includes('/')) {
        refuse(vscode.l10n.t('The server never plans a source in a subdirectory by itself; check a unit that imports it.'));
        return;
    }
    const args = await argumentFile(target);
    if (!args.found) {
        refuse(vscode.l10n.t('The server compiler is not prepared: {0} was not found. Run the Gradle task alamCheckClasspath once.', args.file));
        return;
    }
    const key = target.uri.toString();
    const ticket = (runs.get(key) ?? 0) + 1;
    runs.set(key, ticket);
    try {
        const context = project.contextOf(target);
        const rulesFile = context.files?.rules ?? '-';
        const candidate = rulesFile === '-' ? '-' : path.join(path.dirname(rulesFile), CONFIG_FILE);
        const configFile = candidate !== '-' && await exists(candidate) ? candidate : '-';
        const text = (await fs.readFile(target.uri.fsPath, 'utf8')).replace(/^\uFEFF/, '');
        const java = vscode.workspace.getConfiguration('alamAnalyzer').get('server.javaCommand', 'java') || 'java';
        const stdout = await execute(java, ['@' + args.file, MAIN_CLASS, root, rulesFile, configFile, origin]);
        if (runs.get(key) !== ticket) {
            return;
        }
        const unit = flycheck.parseReport(stdout)?.get(origin);
        if (unit === undefined || !unit.read) {
            throw new Error('no report for ' + origin);
        }
        // The run assembles no layouts, so the analysis it is compared with is made without them.
        const own = analyze(text, { ...context, layouts: undefined, siblings: undefined });
        const found = flycheck.compare(unit, own);
        collection.set(target.uri, found.map(toDiagnostic));
        writeReport(origin, unit, own, found);
        const summary = found.length === 0
            ? vscode.l10n.t('The server compiler agrees with the analyzer on {0}: {1} diagnostic(s) compared.', origin, unit.diagnostics.length)
            : vscode.l10n.t('The server compiler and the analyzer differ on {0} in {1} place(s); see Problems.', origin, found.length);
        vscode.window.setStatusBarMessage(summary, 10000);
        // A run on save speaks up only when it found something; a run by command always names its outcome.
        if (!quiet || found.length > 0) {
            const open = vscode.l10n.t('Show Report');
            const shown = found.length === 0 ? vscode.window.showInformationMessage(summary, open) : vscode.window.showWarningMessage(summary, open);
            void shown.then((picked) => {
                if (picked === open) {
                    report.show(true);
                }
            });
        }
    } catch (error) {
        log.warn('server compiler run failed: ' + String(error));
        refuse(vscode.l10n.t('The server compiler could not be run: {0}', error instanceof Error ? error.message : String(error)));
    }
}

/**
 * Registers the comparison with the server compiler.
 *
 * @param {vscode.ExtensionContext} context the extension context, which owns the registrations
 * @param {vscode.LogOutputChannel} channel receives the failures of runs
 * @returns {void}
 */
function register(context, channel) {
    log = channel;
    collection = vscode.languages.createDiagnosticCollection('alam-server');
    report = vscode.window.createOutputChannel('ALAM Server Check');
    context.subscriptions.push(
        collection,
        report,
        vscode.workspace.onDidSaveTextDocument((document) => {
            if (document.languageId === LANGUAGE_ID && vscode.workspace.getConfiguration('alamAnalyzer').get('server.checkOnSave', false)) {
                void check(document, true);
            }
        }),
        // A divergence addresses the text that was run; after an edit its position means nothing.
        vscode.workspace.onDidChangeTextDocument((event) => collection.delete(event.document.uri)),
        vscode.workspace.onDidCloseTextDocument((document) => {
            collection.delete(document.uri);
            runs.delete(document.uri.toString());
        }));
}

module.exports = { register, check };