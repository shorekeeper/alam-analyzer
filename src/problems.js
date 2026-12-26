'use strict';

/**
 * Publication of compiler diagnostics to the editor.
 *
 * Every unit of the workspace has its diagnostics published, whether a document of it is open or not: the problems of a unit do not depend on its tab. The units are the '.alam' files of the workspace folders outside the configured exclusion pattern; they are listed at registration and again whenever such a file appears or goes, the folders change, or the pattern changes. A document of the language that is not such a file is published while it is open.
 *
 * An open document is analysed when it opens and after each edit, from its live text. Edits are coalesced per document: analysis runs once the document has been quiet for a short interval, so a burst of keystrokes costs one analysis. A unit without an open document is analysed from the text of its file, under the same context an open one gets. Imports make units depend on each other and on files: an edit of any unit, and a change announced by {@link module:project}, analyses every unit again. The units without a document are analysed in slices with a pause between them, so a workspace of many units does not hold the extension host; a further change starts the pass over.
 */

const vscode = require('vscode');
const documents = require('./documents');
const { analyze } = require('./lang/analyze');
const expansion = require('./expansion');
const project = require('./project');
const codes = require('./lang/codes');
const { Severity } = require('./lang/diagnostics');
const reference = require('./reference');

const LANGUAGE_ID = 'alam';
const UNITS_GLOB = '**/*.alam';
const QUIET_MS = 150;

/** Longest time one slice of the background pass analyses units before it yields. */
const SLICE_MS = 12;

/** Converts a one-based compiler coordinate to the zero-based editor coordinate. A diagnostic without a position carries zero and lands on the document start. */
function toEditorCoordinate(value) {
    return Math.max(0, value - 1);
}

function toEditorDiagnostic(diagnostic, uri) {
    const range = new vscode.Range(
        toEditorCoordinate(diagnostic.line), toEditorCoordinate(diagnostic.column),
        toEditorCoordinate(diagnostic.endLine), toEditorCoordinate(diagnostic.endColumn));
    const severity = diagnostic.severity === Severity.ERROR ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning;
    const out = new vscode.Diagnostic(range, diagnostic.message, severity);
    out.source = LANGUAGE_ID;
    // A documented code links to its page.
    out.code = codes.describe(diagnostic.code) === null ? diagnostic.code : { value: diagnostic.code, target: reference.uriOf(diagnostic.code) };
    if (codes.UNNECESSARY.has(diagnostic.code)) {
        out.tags = [vscode.DiagnosticTag.Unnecessary];
    }
    if (diagnostic.related !== undefined) {
        // A related position without a file lies in the document of the diagnostic.
        out.relatedInformation = diagnostic.related.map((entry) => new vscode.DiagnosticRelatedInformation(
            new vscode.Location(entry.file === undefined ? uri : vscode.Uri.file(entry.file), new vscode.Range(
                toEditorCoordinate(entry.span.line), toEditorCoordinate(entry.span.column),
                toEditorCoordinate(entry.span.endLine), toEditorCoordinate(entry.span.endColumn))),
            entry.message));
    }
    return out;
}

/** Returns the key a resource is held under: the path for a file, compared without case on Windows, where the editor may spell one drive letter in two ways. */
function keyOf(uri) {
    if (uri.scheme !== 'file') {
        return uri.toString();
    }
    return process.platform === 'win32' ? uri.fsPath.toLowerCase() : uri.fsPath;
}

/**
 * Registers diagnostic publication for ALAM documents and for the units of the workspace.
 *
 * @param {vscode.ExtensionContext} context the extension context, which owns the registrations
 * @param {vscode.LogOutputChannel} log receives analysis faults
 * @returns {void}
 */
function register(context, log) {
    const collection = vscode.languages.createDiagnosticCollection(LANGUAGE_ID);
    const pending = new Map();
    /** Addresses of the units of the workspace, by key. */
    const known = new Map();
    /** Keys of the units the background pass has still to analyse. */
    const dirty = new Set();
    let sweep;
    let listing;
    let scan = 0;

    const fault = (uri, error) => {
        // Analysis is total by contract; a fault here is a defect of the analyzer. The previous diagnostics stay in place, since an empty set would claim the unit is clean.
        log.error('analysis of ' + uri.toString() + ' failed: ' + (error instanceof Error ? error.stack : String(error)));
    };

    const isOpen = (key) => vscode.workspace.textDocuments.some((document) => keyOf(document.uri) === key);

    const publish = (document) => {
        // The document of an expanded template instance holds a fragment of a unit; analysed as a unit it would report what is no fault.
        if (document.isClosed || document.languageId !== LANGUAGE_ID || document.uri.scheme === expansion.SCHEME) {
            return;
        }
        try {
            collection.set(document.uri, documents.analysisOf(document).diagnostics.map((d) => toEditorDiagnostic(d, document.uri)));
        } catch (error) {
            fault(document.uri, error);
        }
    };

    const publishClosed = (key) => {
        const uri = known.get(key);
        // A unit with an open document is published from that document, or not at all when the document is of another language.
        if (uri === undefined || isOpen(key)) {
            return;
        }
        const text = project.textOf(uri.fsPath);
        if (text === undefined) {
            // Not read yet; the change event follows the read and the unit is analysed then.
            return;
        }
        if (text === null) {
            known.delete(key);
            collection.delete(uri);
            return;
        }
        try {
            collection.set(uri, analyze(text, project.contextOf({ uri })).diagnostics.map((d) => toEditorDiagnostic(d, uri)));
        } catch (error) {
            fault(uri, error);
        }
    };

    const pump = () => {
        sweep = undefined;
        const started = Date.now();
        for (const key of dirty) {
            dirty.delete(key);
            publishClosed(key);
            if (Date.now() - started >= SLICE_MS) {
                break;
            }
        }
        if (dirty.size > 0) {
            // The rest waits for a later turn of the event loop, so requests of the editor are served between slices.
            sweep = setTimeout(pump, 0);
        }
    };

    const scheduleSweep = (delay) => {
        clearTimeout(sweep);
        sweep = setTimeout(pump, delay);
    };

    const cancel = (key) => {
        const timer = pending.get(key);
        if (timer !== undefined) {
            clearTimeout(timer);
            pending.delete(key);
        }
    };

    const scheduleAll = () => {
        for (const document of vscode.workspace.textDocuments) {
            if (document.languageId !== LANGUAGE_ID) {
                continue;
            }
            const key = keyOf(document.uri);
            cancel(key);
            pending.set(key, setTimeout(() => {
                pending.delete(key);
                publish(document);
            }, QUIET_MS));
        }
        for (const key of known.keys()) {
            dirty.add(key);
        }
        scheduleSweep(QUIET_MS);
    };

    /** Lists the units of the workspace again and brings the published set in line with the listing. */
    const rescan = async () => {
        const ticket = ++scan;
        const exclude = vscode.workspace.getConfiguration('alamAnalyzer').get('workspace.exclude', '');
        let found;
        try {
            found = await vscode.workspace.findFiles(UNITS_GLOB, typeof exclude === 'string' && exclude !== '' ? exclude : undefined);
        } catch (error) {
            log.warn('units not listed: ' + String(error));
            return;
        }
        // A later listing is under way or done; this one describes an older state.
        if (ticket !== scan) {
            return;
        }
        const next = new Map(found.filter((uri) => uri.scheme === 'file').map((uri) => [keyOf(uri), uri]));
        for (const [key, uri] of known) {
            if (!next.has(key)) {
                known.delete(key);
                dirty.delete(key);
                if (!isOpen(key)) {
                    collection.delete(uri);
                }
            }
        }
        let added = false;
        for (const [key, uri] of next) {
            if (!known.has(key)) {
                known.set(key, uri);
                dirty.add(key);
                added = true;
            }
        }
        if (added) {
            scheduleSweep(0);
        }
    };

    const scheduleRescan = () => {
        clearTimeout(listing);
        listing = setTimeout(() => void rescan(), QUIET_MS);
    };

    // Changes of content reach the units through the project; this watcher only tells that the set of units changed.
    const watcher = vscode.workspace.createFileSystemWatcher(UNITS_GLOB, false, true, false);

    context.subscriptions.push(
        collection,
        watcher,
        watcher.onDidCreate(scheduleRescan),
        watcher.onDidDelete(scheduleRescan),
        project.onDidChange(scheduleAll),
        vscode.workspace.onDidChangeWorkspaceFolders(scheduleRescan),
        vscode.workspace.onDidChangeConfiguration((event) => {
            if (event.affectsConfiguration('alamAnalyzer.workspace.exclude')) {
                scheduleRescan();
            }
        }),
        // A change of language mode arrives as a close and an open, so these two events also cover a document that becomes or stops being ALAM.
        vscode.workspace.onDidOpenTextDocument((document) => {
            // A unit opened under another language is not analysed, and what was published from its file does not describe the document.
            if (document.languageId !== LANGUAGE_ID && known.has(keyOf(document.uri))) {
                collection.delete(document.uri);
            }
            publish(document);
        }),
        vscode.workspace.onDidChangeTextDocument((event) => {
            if (event.document.languageId === LANGUAGE_ID) {
                scheduleAll();
            }
        }),
        vscode.workspace.onDidCloseTextDocument((document) => {
            const key = keyOf(document.uri);
            cancel(key);
            if (known.has(key)) {
                // The document may close with edits that were discarded, so the unit is analysed again from its file; until then its last diagnostics stay.
                dirty.add(key);
                scheduleSweep(QUIET_MS);
            } else {
                collection.delete(document.uri);
            }
        }),
        {
            dispose: () => {
                for (const timer of pending.values()) {
                    clearTimeout(timer);
                }
                pending.clear();
                clearTimeout(sweep);
                clearTimeout(listing);
                dirty.clear();
                known.clear();
                // A listing in flight must not publish after disposal.
                scan++;
            },
        });

    for (const document of vscode.workspace.textDocuments) {
        publish(document);
    }
    void rescan();
}

module.exports = { register };