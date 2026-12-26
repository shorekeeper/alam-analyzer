'use strict';

/**
 * Quick fixes for ALAM documents.
 *
 * The provider is a thin adapter over {@link module:lang/fixes}: it words the title of each fix, converts coordinates, and ties the action to the published diagnostic it answers.
 */

const vscode = require('vscode');
const documents = require('./documents');
const { fixes } = require('./lang/fixes');

const LANGUAGE_ID = 'alam';

/** Title of each fix. */
const TITLES = Object.freeze({
    'add-fields': (fields) => vscode.l10n.t('Add missing fields: {0}', fields),
    'add-otherwise': () => vscode.l10n.t('Add an otherwise branch that repeats the last branch'),
    'add-wildcard': () => vscode.l10n.t('Add a wildcard arm that repeats the last arm'),
    'add-arms': (constructors) => vscode.l10n.t('Add arms for the constructors not covered: {0}', constructors),
    'wrap-to-real': () => vscode.l10n.t('Wrap the Int operand in to_real()'),
    'wrap-round': () => vscode.l10n.t('Wrap the Real operand in round()'),
    'add-use': (rule, automaton) => vscode.l10n.t('Add use {0} to automaton {1}', rule, automaton),
    'add-depart': () => vscode.l10n.t('State the ground with Annotation::Depart'),
});

/** Converts a one-based span to the zero-based range of the editor. */
function toRange(at) {
    return new vscode.Range(at.line - 1, at.column - 1, at.endLine - 1, at.endColumn - 1);
}

/** Renders an edit that carries a caret position as a snippet whose final stop is that position; null when the text cannot be rendered faithfully. */
function toSnippet(document, change) {
    // The editor prepends the leading whitespace of the insertion line to every later line of a snippet. The text holds absolute indentation, so that much is taken off first; a line that does not start with it cannot be rendered.
    const lead = /^[ \t]*/.exec(document.lineAt(change.span.line - 1).text.slice(0, change.span.column - 1))[0];
    const strip = (text) => {
        const lines = text.split('\n');
        for (let i = 1; i < lines.length; i++) {
            if (!lines[i].startsWith(lead)) {
                return null;
            }
            lines[i] = lines[i].slice(lead.length);
        }
        return lines.join('\n');
    };
    const head = strip(change.text.slice(0, change.cursor));
    const tail = strip(change.text.slice(change.cursor));
    return head === null || tail === null ? null : new vscode.SnippetString().appendText(head).appendTabstop(0).appendText(tail);
}

function toWorkspaceEdit(document, edits) {
    const edit = new vscode.WorkspaceEdit();
    // A caret can be placed only through a snippet edit, and the editor performs one as a snippet only when it stands alone.
    if (edits.length === 1 && edits[0].cursor !== undefined && typeof vscode.SnippetTextEdit === 'function') {
        const snippet = toSnippet(document, edits[0]);
        if (snippet !== null) {
            edit.set(document.uri, [new vscode.SnippetTextEdit(toRange(edits[0].span), snippet)]);
            return edit;
        }
    }
    for (const change of edits) {
        edit.replace(document.uri, toRange(change.span), change.text);
    }
    return edit;
}

function provideCodeActions(document, range, context) {
    const found = fixes(documents.analysisOf(document), {
        line: range.start.line + 1, column: range.start.character + 1, endLine: range.end.line + 1, endColumn: range.end.character + 1,
    });
    return found.map((fix) => {
        const action = new vscode.CodeAction(TITLES[fix.title](...fix.args), vscode.CodeActionKind.QuickFix);
        action.edit = toWorkspaceEdit(document, fix.edits);
        // The action is tied to the published diagnostic of the same code and start, so the editor offers it from the problem itself.
        const published = context.diagnostics.find((d) => (typeof d.code === 'object' ? d.code.value : d.code) === fix.code
            && d.range.start.line === fix.diagnostic.line - 1 && d.range.start.character === fix.diagnostic.column - 1);
        if (published !== undefined) {
            action.diagnostics = [published];
        }
        return action;
    });
}

/**
 * Registers quick fixes for ALAM documents.
 *
 * @param {vscode.ExtensionContext} context the extension context, which owns the registration
 * @returns {void}
 */
function register(context) {
    context.subscriptions.push(vscode.languages.registerCodeActionsProvider(
        { language: LANGUAGE_ID }, { provideCodeActions }, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }));
}

module.exports = { register };