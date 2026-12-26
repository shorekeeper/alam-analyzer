'use strict';

/**
 * Semantic highlighting for ALAM documents.
 *
 * The provider is a thin adapter over {@link module:lang/semantic}: the legend is the type and modifier tables of that module, and this module converts coordinates.
 */

const vscode = require('vscode');
const documents = require('./documents');
const { TOKEN_TYPES, TOKEN_MODIFIERS, semanticTokens } = require('./lang/semantic');

const LANGUAGE_ID = 'alam';

const legend = new vscode.SemanticTokensLegend([...TOKEN_TYPES], [...TOKEN_MODIFIERS]);

function provideDocumentSemanticTokens(document) {
    const builder = new vscode.SemanticTokensBuilder(legend);
    for (const mark of semanticTokens(documents.analysisOf(document))) {
        const line = mark.line - 1;
        const character = mark.column - 1;
        builder.push(new vscode.Range(line, character, line, character + mark.length), mark.type, [...mark.modifiers]);
    }
    return builder.build();
}

/**
 * Registers semantic highlighting for ALAM documents.
 *
 * @param {vscode.ExtensionContext} context the extension context, which owns the registration
 * @returns {void}
 */
function register(context) {
    context.subscriptions.push(
        vscode.languages.registerDocumentSemanticTokensProvider({ language: LANGUAGE_ID }, { provideDocumentSemanticTokens }, legend));
}

module.exports = { register };