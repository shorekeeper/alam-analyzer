'use strict';

/**
 * Hierarchies for ALAM documents: the derivation of automata as a type hierarchy, and the instantiation of templates as a call hierarchy.
 *
 * The providers are thin adapters over {@link module:lang/hierarchy}; this module converts coordinates and picks icons.
 */

const vscode = require('vscode');
const documents = require('./documents');
const hierarchy = require('./lang/hierarchy');

const LANGUAGE_ID = 'alam';

/** Editor symbol kind of each declaration kind; the kinds agree with those of the outline. */
const KINDS = Object.freeze({
    automaton: vscode.SymbolKind.Package,
    template: vscode.SymbolKind.Interface,
    rule: vscode.SymbolKind.Event,
    constant: vscode.SymbolKind.Constant,
    matrix: vscode.SymbolKind.Array,
    transform: vscode.SymbolKind.Function,
});

/** Converts a one-based span to the zero-based range of the editor. */
function toRange(at) {
    return new vscode.Range(at.line - 1, at.column - 1, at.endLine - 1, at.endColumn - 1);
}

function position(at) {
    return [at.line + 1, at.character + 1];
}

/** Returns the analysis of the document an item of a hierarchy lies in. */
async function analysisAt(uri) {
    return documents.analysisOf(await vscode.workspace.openTextDocument(uri));
}

const typeItem = (uri, item) => new vscode.TypeHierarchyItem(KINDS[item.kind], item.name, '', uri, toRange(item.span), toRange(item.at));
const callItem = (uri, item) => new vscode.CallHierarchyItem(KINDS[item.kind], item.name, '', uri, toRange(item.span), toRange(item.at));

/**
 * Registers the hierarchies for ALAM documents.
 *
 * @param {vscode.ExtensionContext} context the extension context, which owns the registrations
 * @returns {void}
 */
function register(context) {
    const selector = { language: LANGUAGE_ID };
    context.subscriptions.push(
        vscode.languages.registerTypeHierarchyProvider(selector, {
            prepareTypeHierarchy: (document, at) => {
                const item = hierarchy.itemAt(documents.analysisOf(document), ...position(at), 'automaton');
                return item === null ? undefined : [typeItem(document.uri, item)];
            },
            provideTypeHierarchySupertypes: async (item) => hierarchy.parents(await analysisAt(item.uri), item.name).map((found) => typeItem(item.uri, found)),
            provideTypeHierarchySubtypes: async (item) => hierarchy.descendants(await analysisAt(item.uri), item.name).map((found) => typeItem(item.uri, found)),
        }),
        vscode.languages.registerCallHierarchyProvider(selector, {
            prepareCallHierarchy: (document, at) => {
                const item = hierarchy.itemAt(documents.analysisOf(document), ...position(at), 'template');
                return item === null ? undefined : [callItem(document.uri, item)];
            },
            provideCallHierarchyIncomingCalls: async (item) => hierarchy.callers(await analysisAt(item.uri), item.name)
                .map((found) => new vscode.CallHierarchyIncomingCall(callItem(item.uri, found.item), found.sites.map(toRange))),
            provideCallHierarchyOutgoingCalls: async (item) => hierarchy.callees(await analysisAt(item.uri), item.name)
                .map((found) => new vscode.CallHierarchyOutgoingCall(callItem(item.uri, found.item), found.sites.map(toRange))),
        }));
}

module.exports = { register };