'use strict';

/**
 * Expansions as documents of the editor.
 *
 * The module is a thin adapter over {@link module:lang/expansion}: what the construct at the caret expands to is shown beside the editor, in a document under a scheme of its own, one for template instances and one for stamped layouts. A further expansion replaces the content of its document.
 */

const vscode = require('vscode');
const documents = require('./documents');
const { expansionAt } = require('./lang/expansion');

const LANGUAGE_ID = 'alam';
const SCHEME = 'alam-expansion';

/** Content of each expansion document, by address. */
const contents = new Map();
const changed = new vscode.EventEmitter();

/**
 * Shows what the construct at the caret of the active editor expands to.
 *
 * @returns {Promise<void>}
 */
async function show() {
    const editor = vscode.window.activeTextEditor;
    const found = editor === undefined || editor.document.languageId !== LANGUAGE_ID ? null
        : expansionAt(documents.analysisOf(editor.document), editor.selection.active.line + 1, editor.selection.active.character + 1);
    if (found === null) {
        void vscode.window.showInformationMessage(vscode.l10n.t('Nothing to expand at this position.'));
        return;
    }
    // The extension of the address gives the document its language: stamped layouts are written in the notation of the layout file.
    const layouts = found.kind === 'layouts';
    const uri = vscode.Uri.from({ scheme: SCHEME, path: layouts ? '/expansion.yml' : '/expansion.alam' });
    contents.set(uri.toString(), (layouts ? '# ' : '// ') + found.title + '\n' + found.text);
    changed.fire(uri);
    const document = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Beside, preview: true, preserveFocus: true });
}

/**
 * Registers the documents of expansions.
 *
 * @param {vscode.ExtensionContext} context the extension context, which owns the registrations
 * @returns {void}
 */
function register(context) {
    context.subscriptions.push(changed, vscode.workspace.registerTextDocumentContentProvider(SCHEME, {
        onDidChange: changed.event,
        provideTextDocumentContent: (uri) => contents.get(uri.toString()) ?? '',
    }));
}

module.exports = { register, show, SCHEME };