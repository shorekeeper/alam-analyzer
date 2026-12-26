'use strict';

/**
 * What the word 'exclusive' does, shown where it is written.
 *
 * The module is a thin adapter over {@link module:lang/dispatch}: the hover of the word lists the candidates its rule keeps from an event, and the word is rendered by whether there are any. Both need the other units, which {@link module:corpus} collects, so they arrive after the features that read one document.
 */

const vscode = require('vscode');
const corpora = require('./corpus');
const documents = require('./documents');
const dispatching = require('./lang/dispatch');
const project = require('./project');

const LANGUAGE_ID = 'alam';
const QUIET_MS = 300;

/** The dispatch order of each collected set of units; a set is collected once per generation and shared by its requests. */
const orders = new WeakMap();

/**
 * Returns the dispatch order of a collected set of units.
 *
 * @param {Array<object>} units the units, as {@link module:corpus} returns them
 * @returns {Map<string, Array<object>>} the candidates by event
 */
function orderOf(units) {
    let held = orders.get(units);
    if (held === undefined) {
        held = dispatching.order(units);
        orders.set(units, held);
    }
    return held;
}

/** Converts a one-based span to the zero-based range of the editor. */
function toRange(at) {
    return new vscode.Range(at.line - 1, at.column - 1, at.endLine - 1, at.endColumn - 1);
}

/** Escapes the characters Markdown gives a meaning to, so a file name is shown as written. */
function escapeMarkdown(text) {
    return text.replace(/[\\`*_{}[\]()#+\-.!|<>~&=]/g, '\\$&');
}

async function provideHover(document, position) {
    const hit = dispatching.exclusiveAt(documents.analysisOf(document), position.line + 1, position.character + 1);
    if (hit === null) {
        return undefined;
    }
    const corpus = await corpora.collect(document, false);
    if (corpus === null) {
        return undefined;
    }
    // Under an event that cannot complete its sequence the rule does not hold, so it has no say there.
    const rows = dispatching.suppressed(orderOf(corpus.units), corpus.file, hit.name).filter((row) => row.holds);
    // Names of automata and rules are identifiers and cannot hold a backtick.
    const lines = rows.length === 0
        ? [vscode.l10n.t('No automaton of a top-level unit uses the rule; the word has no effect.')]
        : rows.map((row) => (row.after.length === 0
            ? vscode.l10n.t('{0} on {1}: no candidate is ordered after it', '`' + row.automaton + '`', row.event)
            : vscode.l10n.t('{0} on {1}: suppresses {2}', '`' + row.automaton + '`', row.event,
                row.after.map((c) => '`' + c.automaton + '.' + c.rule + '` (' + escapeMarkdown(c.origin) + ')').join(', '))));
    return new vscode.Hover(new vscode.MarkdownString(lines.join('  \n')), toRange(hit.span));
}

/**
 * Registers the hover and the rendering of the exclusivity mark for ALAM documents.
 *
 * @param {vscode.ExtensionContext} context the extension context, which owns the registrations
 * @returns {void}
 */
function register(context) {
    const active = vscode.window.createTextEditorDecorationType({
        color: new vscode.ThemeColor('alamAnalyzer.emphasisHeavy'), fontWeight: 'bold', rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
    });
    const idle = vscode.window.createTextEditorDecorationType({
        color: new vscode.ThemeColor('alamAnalyzer.emphasisInert'), fontStyle: 'italic', rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
    });
    let timer;

    const apply = async (editor) => {
        const document = editor.document;
        if (document.languageId !== LANGUAGE_ID) {
            return;
        }
        const version = document.version;
        const ranges = { active: [], idle: [] };
        if (vscode.workspace.getConfiguration('alamAnalyzer').get('emphasis.enabled', true)) {
            try {
                const corpus = await corpora.collect(document, false);
                // The wait may have outlived the text or the editor; a later pass serves what replaced them.
                if (document.version !== version || !vscode.window.visibleTextEditors.includes(editor)) {
                    return;
                }
                if (corpus !== null) {
                    const byEvent = orderOf(corpus.units);
                    for (const mark of dispatching.exclusives(documents.analysisOf(document))) {
                        const effective = dispatching.suppressed(byEvent, corpus.file, mark.name).some((row) => row.after.length > 0);
                        (effective ? ranges.active : ranges.idle).push(toRange(mark.span));
                    }
                }
            } catch {
                // The units could not be collected; the marks in place stay.
                return;
            }
        }
        editor.setDecorations(active, ranges.active);
        editor.setDecorations(idle, ranges.idle);
    };

    const applyAll = () => vscode.window.visibleTextEditors.forEach((editor) => void apply(editor));
    const applySoon = () => {
        clearTimeout(timer);
        timer = setTimeout(applyAll, QUIET_MS);
    };

    context.subscriptions.push(
        active,
        idle,
        vscode.languages.registerHoverProvider({ language: LANGUAGE_ID }, { provideHover }),
        vscode.window.onDidChangeVisibleTextEditors(applyAll),
        project.onDidChange(applySoon),
        vscode.workspace.onDidChangeTextDocument((event) => {
            if (event.document.languageId === LANGUAGE_ID) {
                applySoon();
            }
        }),
        vscode.workspace.onDidChangeConfiguration((event) => {
            if (event.affectsConfiguration('alamAnalyzer.emphasis')) {
                applyAll();
            }
        }),
        { dispose: () => clearTimeout(timer) });

    applyAll();
}

module.exports = { register, orderOf };