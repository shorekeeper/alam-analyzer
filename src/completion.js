'use strict';

/**
 * Completion for ALAM documents.
 *
 * The provider is a thin adapter over {@link module:lang/complete}: it maps proposal kinds to the icons of the editor, renders the grammar production of a proposal as its documentation, and keeps the order of the proposals.
 */

const vscode = require('vscode');
const { complete } = require('./lang/complete');
const project = require('./project');
const grammar = require('./lang/grammar');

const LANGUAGE_ID = 'alam';

/** Editor item kind of each proposal kind. */
const ITEM_KINDS = new Map([
    ['keyword', vscode.CompletionItemKind.Keyword],
    ['constant', vscode.CompletionItemKind.Constant],
    ['schema', vscode.CompletionItemKind.Struct],
    ['record', vscode.CompletionItemKind.Struct],
    ['matrix', vscode.CompletionItemKind.Variable],
    ['transform', vscode.CompletionItemKind.Function],
    ['template', vscode.CompletionItemKind.Function],
    ['intrinsic', vscode.CompletionItemKind.Function],
    ['function', vscode.CompletionItemKind.Function],
    ['rule', vscode.CompletionItemKind.Class],
    ['automaton', vscode.CompletionItemKind.Module],
    ['parameter', vscode.CompletionItemKind.Variable],
    ['binding', vscode.CompletionItemKind.Variable],
    ['template-parameter', vscode.CompletionItemKind.TypeParameter],
    ['field', vscode.CompletionItemKind.Field],
    ['event', vscode.CompletionItemKind.Interface],
    ['sum', vscode.CompletionItemKind.Enum],
    ['constructor', vscode.CompletionItemKind.EnumMember],
    ['type', vscode.CompletionItemKind.Class],
    ['snippet', vscode.CompletionItemKind.Snippet],
]);

function provideCompletionItems(document, position) {
    return complete(document.getText(), position.line + 1, position.character + 1, project.contextOf(document)).map((proposal, index) => {
        const item = new vscode.CompletionItem(proposal.label, ITEM_KINDS.get(proposal.kind));
        if (proposal.detail !== undefined) {
            item.detail = proposal.detail;
        }
        if (proposal.production !== undefined) {
            item.documentation = new vscode.MarkdownString().appendCodeblock(grammar.render(proposal.production), 'ebnf');
        }
        if (proposal.snippet !== undefined) {
            item.insertText = new vscode.SnippetString(proposal.snippet);
        }
        // The proposals arrive ordered by proximity; the editor sorts by this key before it sorts by label.
        item.sortText = String(index).padStart(4, '0');
        return item;
    });
}

/**
 * Registers completion for ALAM documents.
 *
 * @param {vscode.ExtensionContext} context the extension context, which owns the registration
 * @returns {void}
 */
function register(context) {
    context.subscriptions.push(
        vscode.languages.registerCompletionItemProvider({ language: LANGUAGE_ID }, { provideCompletionItems }, '.', ':'));
}

module.exports = { register };