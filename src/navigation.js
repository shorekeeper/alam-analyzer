'use strict';

/**
 * Editor features driven by the names of a document: go to definition, find references, occurrence and frame highlighting, rename, and the symbol search of the workspace.
 *
 * Each provider is a thin adapter over {@link module:lang/navigate}, {@link module:lang/rename}, {@link module:lang/crossref}, and {@link module:lang/symbols}: this module converts coordinates and words the refusals of a rename. References and rename of a name other units may see run over the units {@link module:corpus} collects; every other name is served from the analysis of its own document.
 */

const fs = require('node:fs/promises');
const path = require('node:path');
const vscode = require('vscode');
const corpora = require('./corpus');
const documents = require('./documents');
const crossref = require('./lang/crossref');
const navigate = require('./lang/navigate');
const renaming = require('./lang/rename');
const selecting = require('./lang/select');
const { declared } = require('./lang/symbols');
const project = require('./project');

const LANGUAGE_ID = 'alam';

const HIGHLIGHT_KINDS = Object.freeze({
    write: vscode.DocumentHighlightKind.Write,
    read: vscode.DocumentHighlightKind.Read,
    text: vscode.DocumentHighlightKind.Text,
});

/** Editor symbol kind of each listed declaration kind; the kinds agree with those of the outline. */
const SYMBOL_KINDS = Object.freeze({
    constant: vscode.SymbolKind.Constant,
    schema: vscode.SymbolKind.Struct,
    matrix: vscode.SymbolKind.Array,
    function: vscode.SymbolKind.Function,
    template: vscode.SymbolKind.Interface,
    rule: vscode.SymbolKind.Event,
    automaton: vscode.SymbolKind.Package,
});

/** Message of each rename refusal. */
const REFUSALS = Object.freeze({
    'no-name': () => vscode.l10n.t('This position holds no name that can be renamed.'),
    'builtin': (name) => vscode.l10n.t('The name {0} is built into the language and cannot be renamed.', name),
    'invalid-name': (name) => vscode.l10n.t('{0} is not a valid name.', name),
    'conflict': (name) => vscode.l10n.t('Renaming to {0} changes what a name refers to or introduces an error.', name),
    'incomplete': (name) => vscode.l10n.t('The document has errors that can hide uses of {0}; resolve them before renaming.', name),
    'external': (name) => vscode.l10n.t('The name {0} is declared in an imported file; rename it there.', name),
});

/** The symbols of the workspace, with the generation of the project they were listed for. */
let listed = null;

/** Converts a one-based span to the zero-based range of the editor. */
function toRange(at) {
    return new vscode.Range(at.line - 1, at.column - 1, at.endLine - 1, at.endColumn - 1);
}

function provideDefinition(document, position) {
    const analysis = documents.analysisOf(document);
    // The template name of an instantiation leads to the specialisation it selects; the primary is reached from there, or directly when it is the one selected.
    const chosen = selecting.selectedAt(analysis, position.line + 1, position.character + 1);
    if (chosen !== null) {
        return new vscode.Location(document.uri, toRange(chosen));
    }
    const at = navigate.definition(analysis, position.line + 1, position.character + 1);
    if (at !== null) {
        return new vscode.Location(document.uri, toRange(at));
    }
    const far = navigate.origin(analysis, position.line + 1, position.character + 1);
    if (far !== null) {
        return new vscode.Location(vscode.Uri.file(far.file), toRange(far.span));
    }
    const held = navigate.registry(analysis, position.line + 1, position.character + 1);
    if (held === null) {
        return undefined;
    }
    // A stamping unit is named relative to the definitions directory; an expansion of this unit carries neither a file nor a unit.
    const uri = held.file !== null ? vscode.Uri.file(held.file)
        : held.unit !== null ? vscode.Uri.file(path.join(project.definitionsRoot(document), held.unit)) : document.uri;
    return new vscode.Location(uri, toRange(held.span));
}

async function provideReferences(document, position, context) {
    const line = position.line + 1;
    const column = position.character + 1;
    const corpus = await corpora.collect(document, false);
    const found = corpus === null ? null : crossref.references(corpus.units, corpus.file, line, column, context.includeDeclaration);
    if (found !== null) {
        // The unit of the document keeps the address the editor knows it under.
        return found.map((hit) => new vscode.Location(hit.file === corpus.file ? document.uri : vscode.Uri.file(hit.file), toRange(hit.span)));
    }
    return navigate.references(documents.analysisOf(document), line, column, context.includeDeclaration)
        .map((at) => new vscode.Location(document.uri, toRange(at)));
}

function provideDocumentHighlights(document, position) {
    return navigate.highlights(documents.analysisOf(document), position.line + 1, position.character + 1)
        .map((highlight) => new vscode.DocumentHighlight(toRange(highlight.span), HIGHLIGHT_KINDS[highlight.kind]));
}

function prepareRename(document, position) {
    const result = crossref.prepare(documents.analysisOf(document), position.line + 1, position.character + 1);
    if (!result.ok) {
        // The editor shows the message of a rejected preparation beside the caret.
        throw new Error(REFUSALS[result.reason](result.name));
    }
    return { range: toRange(result.span), placeholder: result.name };
}

async function provideRenameEdits(document, position, newName) {
    const line = position.line + 1;
    const column = position.character + 1;
    const analysis = documents.analysisOf(document);
    const shared = crossref.sharedName(analysis, line, column);
    let result = null;
    let home = null;
    if (shared !== null) {
        // A name other units may see is renamed only over a view of every unit taken for this request; without one its uses elsewhere would keep the old name.
        const corpus = await corpora.collect(document, true);
        if (corpus === null || !corpus.complete) {
            result = { ok: false, reason: 'incomplete', name: shared };
        } else {
            home = corpus.file;
            result = crossref.rename(corpus.units, corpus.file, line, column, newName, corpora.FOLD);
        }
    }
    result ??= renaming.rename(analysis, line, column, newName);
    if (!result.ok) {
        throw new Error(REFUSALS[result.reason](result.name));
    }
    const edit = new vscode.WorkspaceEdit();
    for (const change of result.edits) {
        const uri = change.file === undefined || change.file === home ? document.uri : vscode.Uri.file(change.file);
        edit.replace(uri, toRange(change.span), change.text);
    }
    return edit;
}

/** Reports whether the characters of a query occur in a name in their order, without regard to case. */
function matches(name, query) {
    const text = name.toLowerCase();
    let at = 0;
    for (const c of query) {
        at = text.indexOf(c, at);
        if (at < 0) {
            return false;
        }
        at++;
    }
    return true;
}

async function provideWorkspaceSymbols(query) {
    const generation = project.generation();
    if (listed === null || listed.generation !== generation) {
        const exclude = vscode.workspace.getConfiguration('alamAnalyzer').get('workspace.exclude', '');
        const files = await vscode.workspace.findFiles('**/*.alam', typeof exclude === 'string' && exclude !== '' ? exclude : undefined);
        const open = new Map(vscode.workspace.textDocuments.map((document) => [document.uri.toString(), document]));
        const symbols = [];
        for (const uri of files) {
            let text;
            const document = open.get(uri.toString());
            if (document !== undefined) {
                text = document.getText();
            } else {
                try {
                    text = (await fs.readFile(uri.fsPath, 'utf8')).replace(/^\uFEFF/, '');
                } catch {
                    continue;
                }
            }
            const container = vscode.workspace.asRelativePath(uri);
            for (const symbol of declared(text)) {
                symbols.push(new vscode.SymbolInformation(symbol.name, SYMBOL_KINDS[symbol.kind], container, new vscode.Location(uri, toRange(symbol.span))));
            }
        }
        listed = { generation, symbols };
    }
    const needle = query.toLowerCase();
    return listed.symbols.filter((symbol) => matches(symbol.name, needle));
}

/**
 * Registers the name-driven features for ALAM documents.
 *
 * @param {vscode.ExtensionContext} context the extension context, which owns the registrations
 * @returns {void}
 */
function register(context) {
    const selector = { language: LANGUAGE_ID };
    context.subscriptions.push(
        vscode.languages.registerDefinitionProvider(selector, { provideDefinition }),
        vscode.languages.registerReferenceProvider(selector, { provideReferences }),
        vscode.languages.registerDocumentHighlightProvider(selector, { provideDocumentHighlights }),
        vscode.languages.registerRenameProvider(selector, { prepareRename, provideRenameEdits }),
        vscode.languages.registerWorkspaceSymbolProvider({ provideWorkspaceSymbols }));
}

module.exports = { register };