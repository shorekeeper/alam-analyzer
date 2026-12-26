'use strict';

/**
 * Emphasis of measures, durations, and layout-decided fields in ALAM editors.
 *
 * The module is a thin adapter over {@link module:lang/emphasis}: each level is one decoration whose colours are theme colours contributed by the manifest, and this module converts coordinates. The levels of the scale colour the text; the top of the scale also carries a background and a mark in the overview ruler, since it is what a reader must not miss; a deferred token is underlined, which leaves its colour to whatever else classifies it. The decorations of an editor follow its document after a short quiet interval and are withdrawn when the setting switches them off.
 */

const vscode = require('vscode');
const documents = require('./documents');
const { LEVELS, emphasis } = require('./lang/emphasis');
const project = require('./project');

const LANGUAGE_ID = 'alam';
const QUIET_MS = 150;

const color = (name) => new vscode.ThemeColor('alamAnalyzer.' + name);

/** Rendering of each level. */
const STYLES = Object.freeze({
    calm: () => ({ color: color('emphasisCalm') }),
    notable: () => ({ color: color('emphasisNotable') }),
    heavy: () => ({ color: color('emphasisHeavy') }),
    terminal: () => ({
        color: color('emphasisTerminal'),
        backgroundColor: color('emphasisTerminalBackground'),
        fontWeight: 'bold',
        borderRadius: '2px',
        overviewRulerColor: color('emphasisTerminal'),
        overviewRulerLane: vscode.OverviewRulerLane.Right,
    }),
    inert: () => ({ color: color('emphasisInert'), fontStyle: 'italic' }),
    // The wavy underline belongs to diagnostics; a dotted one reads as a reference to something stated elsewhere.
    deferred: () => ({ textDecoration: 'underline dotted' }),
});

/**
 * Registers the emphasis for ALAM editors.
 *
 * @param {vscode.ExtensionContext} context the extension context, which owns the registrations
 * @returns {void}
 */
function register(context) {
    const types = new Map(LEVELS.map((level) => [level, vscode.window.createTextEditorDecorationType({
        ...STYLES[level](), rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
    })]));
    let timer;

    const apply = (editor) => {
        if (editor.document.languageId !== LANGUAGE_ID) {
            return;
        }
        const ranges = new Map(LEVELS.map((level) => [level, []]));
        if (vscode.workspace.getConfiguration('alamAnalyzer').get('emphasis.enabled', true)) {
            try {
                for (const mark of emphasis(documents.analysisOf(editor.document))) {
                    const line = mark.line - 1;
                    const character = mark.column - 1;
                    ranges.get(mark.level).push(new vscode.Range(line, character, line, character + mark.length));
                }
            } catch {
                // Analysis is total by contract; should it fault, the decorations in place stay, and the fault is logged where diagnostics are published.
                return;
            }
        }
        for (const [level, type] of types) {
            editor.setDecorations(type, ranges.get(level));
        }
    };

    const applyAll = () => vscode.window.visibleTextEditors.forEach(apply);
    const applySoon = () => {
        clearTimeout(timer);
        timer = setTimeout(applyAll, QUIET_MS);
    };

    context.subscriptions.push(
        ...types.values(),
        vscode.window.onDidChangeVisibleTextEditors(applyAll),
        // The deferred marks depend on the layout file and on the other units, which change without an edit of the document shown.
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

module.exports = { register };