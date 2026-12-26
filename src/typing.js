'use strict';

/**
 * Editor features driven by the types of a document: inline annotations and signature help.
 *
 * Each provider is a thin adapter over {@link module:lang/hints}, {@link module:lang/queries}, and {@link module:lang/signature}; this module converts coordinates.
 */

const vscode = require('vscode');
const documents = require('./documents');
const { inlay } = require('./lang/hints');
const { queries } = require('./lang/queries');
const { signatureAt } = require('./lang/signature');

const LANGUAGE_ID = 'alam';

function provideInlayHints(document, range) {
    const out = [];
    const analysis = documents.analysisOf(document);
    for (const hint of [...inlay(analysis), ...queries(analysis)]) {
        const position = new vscode.Position(hint.line - 1, hint.column - 1);
        if (!range.contains(position)) {
            continue;
        }
        const kind = hint.kind === 'type' ? vscode.InlayHintKind.Type : hint.kind === 'parameter' ? vscode.InlayHintKind.Parameter : undefined;
        const item = new vscode.InlayHint(position, hint.label, kind);
        // A parameter label stands before its value and is set apart from it; a type label continues the name it follows; a computed value follows what it was computed from and is set apart on its left.
        item.paddingRight = hint.kind === 'parameter';
        item.paddingLeft = hint.kind === 'value';
        out.push(item);
    }
    return out;
}

function provideSignatureHelp(document, position) {
    const found = signatureAt(documents.analysisOf(document), position.line + 1, position.character + 1);
    if (found === null) {
        return undefined;
    }
    const help = new vscode.SignatureHelp();
    help.signatures = found.signatures.map((signature) => {
        const information = new vscode.SignatureInformation(signature.label);
        information.parameters = signature.parameters.map((range) => new vscode.ParameterInformation([range[0], range[1]]));
        return information;
    });
    help.activeSignature = found.activeSignature;
    help.activeParameter = found.activeParameter;
    return help;
}

/**
 * Registers the type-driven features for ALAM documents.
 *
 * @param {vscode.ExtensionContext} context the extension context, which owns the registrations
 * @returns {void}
 */
function register(context) {
    const selector = { language: LANGUAGE_ID };
    context.subscriptions.push(
        vscode.languages.registerInlayHintsProvider(selector, { provideInlayHints }),
        vscode.languages.registerSignatureHelpProvider(selector, { provideSignatureHelp }, '(', ',', '<'));
}

module.exports = { register };