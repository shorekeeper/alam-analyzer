'use strict';

/**
 * Evaluation phases in ALAM editors: a strip at the left of the lines of a trigger, a guard, and a verdict.
 *
 * The module is a thin adapter over {@link module:lang/phases}. The strips take the theme colours of the emphasis scale and follow its setting: what is reduced at load is shown in the inert colour, what may read the environment in the notable one, and what may not in the calm one.
 */

const vscode = require('vscode');
const documents = require('./documents');
const { phases } = require('./lang/phases');

const LANGUAGE_ID = 'alam';
const QUIET_MS = 150;

/** Theme colour of each phase. */
const COLORS = Object.freeze({ load: 'alamAnalyzer.emphasisInert', query: 'alamAnalyzer.emphasisNotable', pure: 'alamAnalyzer.emphasisCalm' });

/**
 * Registers the phase strips for ALAM editors.
 *
 * @param {vscode.ExtensionContext} context the extension context, which owns the registrations
 * @returns {void}
 */
function register(context) {
    const types = new Map(Object.entries(COLORS).map(([phase, name]) => [phase, vscode.window.createTextEditorDecorationType({
        isWholeLine: true, borderStyle: 'solid', borderWidth: '0 0 0 2px', borderColor: new vscode.ThemeColor(name),
    })]));
    let timer;

    const apply = (editor) => {
        if (editor.document.languageId !== LANGUAGE_ID) {
            return;
        }
        const ranges = new Map([...types.keys()].map((phase) => [phase, []]));
        if (vscode.workspace.getConfiguration('alamAnalyzer').get('emphasis.enabled', true)) {
            try {
                for (const part of phases(documents.analysisOf(editor.document))) {
                    ranges.get(part.phase).push(new vscode.Range(part.startLine - 1, 0, part.endLine - 1, 0));
                }
            } catch {
                // Analysis is total by contract; should it fault, the strips in place stay.
                return;
            }
        }
        for (const [phase, type] of types) {
            editor.setDecorations(type, ranges.get(phase));
        }
    };

    const applyAll = () => vscode.window.visibleTextEditors.forEach(apply);

    context.subscriptions.push(
        ...types.values(),
        vscode.window.onDidChangeVisibleTextEditors(applyAll),
        vscode.workspace.onDidChangeTextDocument((event) => {
            if (event.document.languageId === LANGUAGE_ID) {
                clearTimeout(timer);
                timer = setTimeout(applyAll, QUIET_MS);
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