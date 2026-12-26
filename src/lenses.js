'use strict';

/**
 * Code lenses for ALAM documents.
 *
 * The provider is a thin adapter over {@link module:lang/lenses}: it words the lenses and converts coordinates. The uses of a declaration other units may see are gathered over the units {@link module:corpus} collects, when the lens is resolved, which the editor asks only for the lenses in view; every other lens is complete as provided. A lens whose document changed while it waited is worded from the uses of its own unit and opens nothing. The standing of an automaton in the dispatch order is worded from {@link module:lang/dispatch} over the same units, and its lens opens the order of every event the automaton observes. The permissions a rule needs and its simulation command are complete as provided; the command is copied when its lens is picked.
 */

const vscode = require('vscode');
const corpora = require('./corpus');
const { orderOf } = require('./dispatch');
const dispatching = require('./lang/dispatch');
const documents = require('./documents');
const crossref = require('./lang/crossref');
const { lenses } = require('./lang/lenses');
const navigate = require('./lang/navigate');
const project = require('./project');

const LANGUAGE_ID = 'alam';

/** Quiet interval after which the lenses are asked for again when a unit or a data file changed. */
const REFRESH_MS = 500;

/** Most rule names a membership lens spells out. */
const SHOWN_RULES = 8;

/** A lens that remembers the document and the lens data it was built from, for its resolution. */
class UnitLens extends vscode.CodeLens {

    constructor(range, document, data) {
        super(range);
        this.document = document;
        this.version = document.version;
        this.data = data;
    }
}

/** Converts a one-based span to the zero-based range of the editor. */
function toRange(at) {
    return new vscode.Range(at.line - 1, at.column - 1, at.endLine - 1, at.endColumn - 1);
}

function usesTitle(uses) {
    return uses === 1 ? vscode.l10n.t('1 reference') : vscode.l10n.t('{0} references', uses);
}

/** Builds the command of a references lens: the list of the uses, or a bare title when there is nothing to list. */
function usesCommand(document, data, locations) {
    const title = usesTitle(locations.length);
    if (locations.length === 0) {
        return { title, command: '' };
    }
    return {
        title,
        command: 'editor.action.showReferences',
        arguments: [document.uri, new vscode.Position(data.at.line - 1, data.at.column - 1), locations],
    };
}

function ownLocations(document, data) {
    return navigate.references(documents.analysisOf(document), data.at.line, data.at.column, false)
        .map((at) => new vscode.Location(document.uri, toRange(at)));
}

function provideCodeLenses(document) {
    return lenses(documents.analysisOf(document)).map((data) => {
        const lens = new UnitLens(toRange(data.anchor), document, data);
        if (data.kind === 'members') {
            const shown = data.rules.slice(0, SHOWN_RULES).join(', ') + (data.rules.length > SHOWN_RULES ? ', ...' : '');
            const title = data.rules.length === 0 ? vscode.l10n.t('No rules') : vscode.l10n.t('Rules: {0}', shown);
            lens.command = { title: data.armed === false ? vscode.l10n.t('{0}; not armed in the configuration', title) : title, command: '' };
        } else if (data.kind === 'permissions') {
            // The common prefix of the nodes says nothing and is left out.
            const short = (nodes) => nodes.map((node) => node.replace(/^minutiae\./, '')).join(', ');
            lens.command = {
                title: data.missing !== null && data.missing.length > 0 ? vscode.l10n.t('Missing permissions: {0}', short(data.missing))
                    : data.nodes.length === 0 ? vscode.l10n.t('No permissions needed') : vscode.l10n.t('Permissions: {0}', short(data.nodes)),
                command: '',
            };
        } else if (data.kind === 'simulate') {
            lens.command = { title: data.command, command: 'alamAnalyzer.copyText', arguments: [data.command] };
        } else if (data.kind === 'references' && !data.shared) {
            lens.command = usesCommand(document, data, ownLocations(document, data));
        }
        return lens;
    });
}

async function resolveDispatch(lens) {
    const { document, data } = lens;
    let rows = null;
    try {
        const corpus = await corpora.collect(document, false);
        if (corpus !== null && document.version === lens.version) {
            rows = dispatching.standing(orderOf(corpus.units), corpus.file, data.name);
        }
    } catch {
        // The units could not be collected; the lens says so.
    }
    if (rows === null) {
        lens.command = { title: vscode.l10n.t('Dispatch order not known'), command: '' };
    } else if (rows.length === 0) {
        lens.command = { title: vscode.l10n.t('Observes no event'), command: '' };
    } else {
        lens.command = {
            title: vscode.l10n.t('Dispatch: {0}', rows.map((row) => row.event + ' ' + row.position + '/' + row.total).join(', ')),
            command: 'alamAnalyzer.showDispatchOrder',
            arguments: [document.uri, data.name],
        };
    }
    return lens;
}

/** Shows the candidates of every event an automaton observes, in dispatch order, and opens the rule that is picked. */
async function showDispatchOrder(uri, automaton) {
    const document = vscode.workspace.textDocuments.find((candidate) => candidate.uri.toString() === String(uri));
    const corpus = document === undefined ? null : await corpora.collect(document, false);
    if (corpus === null) {
        return;
    }
    const byEvent = orderOf(corpus.units);
    const items = [];
    for (const row of dispatching.standing(byEvent, corpus.file, automaton)) {
        items.push({ label: row.event, kind: vscode.QuickPickItemKind.Separator });
        byEvent.get(row.event).forEach((candidate, i) => items.push({
            label: (i + 1) + '. ' + candidate.automaton + '.' + candidate.rule,
            // The word is the keyword of the language and is shown as written.
            description: vscode.l10n.t('priority {0}', candidate.priority) + (candidate.exclusive ? ', exclusive' : ''),
            detail: candidate.origin,
            candidate,
        }));
    }
    const picked = await vscode.window.showQuickPick(items, {
        placeHolder: vscode.l10n.t('Dispatch order of automaton {0}', automaton), matchOnDescription: true, matchOnDetail: true,
    });
    if (picked !== undefined && picked.candidate !== undefined) {
        const target = picked.candidate.ruleFile === corpus.file ? document.uri : vscode.Uri.file(picked.candidate.ruleFile);
        await vscode.window.showTextDocument(target, { selection: toRange(picked.candidate.at) });
    }
}

async function resolveCodeLens(lens) {
    const { document, data } = lens;
    if (data.kind === 'dispatch') {
        return resolveDispatch(lens);
    }
    let locations = null;
    try {
        const corpus = await corpora.collect(document, false);
        // The wait may have outlived the text the lens was built over; its positions then address nothing.
        if (document.version === lens.version) {
            const found = corpus === null ? null : crossref.references(corpus.units, corpus.file, data.at.line, data.at.column, false);
            locations = found === null
                ? ownLocations(document, data)
                : found.map((hit) => new vscode.Location(hit.file === corpus.file ? document.uri : vscode.Uri.file(hit.file), toRange(hit.span)));
        }
    } catch {
        // The units could not be collected; the lens falls back to the uses of its own unit.
        locations = document.version === lens.version ? ownLocations(document, data) : null;
    }
    lens.command = locations === null ? { title: usesTitle(data.uses), command: '' } : usesCommand(document, data, locations);
    return lens;
}

/**
 * Registers code lenses for ALAM documents.
 *
 * @param {vscode.ExtensionContext} context the extension context, which owns the registrations
 * @returns {void}
 */
function register(context) {
    const changed = new vscode.EventEmitter();
    let timer;
    // The lenses of one document depend on the other units; the editor asks again by itself only for the document that was edited.
    const refresh = () => {
        clearTimeout(timer);
        timer = setTimeout(() => changed.fire(), REFRESH_MS);
    };
    context.subscriptions.push(
        changed,
        vscode.languages.registerCodeLensProvider({ language: LANGUAGE_ID }, { provideCodeLenses, resolveCodeLens, onDidChangeCodeLenses: changed.event }),
        vscode.commands.registerCommand('alamAnalyzer.showDispatchOrder', showDispatchOrder),
        vscode.commands.registerCommand('alamAnalyzer.copyText', async (text) => {
            await vscode.env.clipboard.writeText(String(text));
            vscode.window.setStatusBarMessage(vscode.l10n.t('Copied to the clipboard'), 2000);
        }),
        project.onDidChange(refresh),
        vscode.workspace.onDidChangeTextDocument((event) => {
            if (event.document.languageId === LANGUAGE_ID) {
                refresh();
            }
        }),
        { dispose: () => clearTimeout(timer) });
}

module.exports = { register };