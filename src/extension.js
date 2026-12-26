'use strict';

/**
 * Entry point of the ALAM Analyzer extension.
 *
 * Activation registers the commands of the manifest, publishes compiler diagnostics for ALAM documents through {@link module:problems}, registers the syntax-driven features of {@link module:syntax}, the name-driven features of {@link module:navigation}, the type-driven features of {@link module:typing}, completion through {@link module:completion}, semantic highlighting through {@link module:highlighting}, quick fixes through {@link module:actions}, code lenses through {@link module:lenses}, emphasis of magnitudes through {@link module:emphasis}, the effect of exclusivity through {@link module:dispatch}, the pages of diagnostic codes through {@link module:reference}, expansions through {@link module:expansion}, hierarchies through {@link module:hierarchy}, evaluation phases through {@link module:phases}, and the comparison with the server compiler through {@link module:flycheck}, with the files a unit depends on supplied by {@link module:project}, and, for a packaged build, joins the liveness protocol of {@link module:liveness}: the host publishes its record and reloads its window when the install script signals another build. An extension that runs from its source tree stays out of the protocol, since no installed build corresponds to it.
 */

const vscode = require('vscode');
const actions = require('./actions');
const completion = require('./completion');
const dispatch = require('./dispatch');
const emphasis = require('./emphasis');
const expansion = require('./expansion');
const flycheck = require('./flycheck');
const hierarchy = require('./hierarchy');
const highlighting = require('./highlighting');
const lenses = require('./lenses');
const liveness = require('./liveness');
const navigation = require('./navigation');
const phases = require('./phases');
const problems = require('./problems');
const project = require('./project');
const reference = require('./reference');
const syntax = require('./syntax');
const typing = require('./typing');

const SIGNAL_POLL_MS = 1000;

/** Path of the published host record, or null when the host published none. */
let hostRecord = null;

/**
 * Activates the extension.
 *
 * @param {vscode.ExtensionContext} context the extension context
 * @returns {Promise<void>}
 */
async function activate(context) {
    const log = vscode.window.createOutputChannel('ALAM Analyzer', { log: true });
    context.subscriptions.push(log);

    const version = String(context.extension.packageJSON.version);
    const build = await liveness.readBuild(context.extensionPath);
    log.info('activated version ' + version + ', build ' + build);

    context.subscriptions.push(vscode.commands.registerCommand('alamAnalyzer.showBuild', () =>
        vscode.window.showInformationMessage(vscode.l10n.t('ALAM Analyzer {0}, build {1}', version, build.slice(0, 12)))));

    // The project tracks what analyses depend on and is registered first, so its listeners run before those that ask for an analysis.
    project.register(context);
    context.subscriptions.push(vscode.commands.registerCommand('alamAnalyzer.setDataDirectory', () => project.chooseDataDirectory()));
    reference.register(context);
    problems.register(context, log);
    syntax.register(context);
    navigation.register(context);
    typing.register(context);
    completion.register(context);
    highlighting.register(context);
    actions.register(context);
    lenses.register(context);
    emphasis.register(context);
    dispatch.register(context);
    expansion.register(context);
    hierarchy.register(context);
    phases.register(context);
    flycheck.register(context, log);
    context.subscriptions.push(vscode.commands.registerCommand('alamAnalyzer.checkWithServer', () => flycheck.check(undefined, false)));
    context.subscriptions.push(vscode.commands.registerCommand('alamAnalyzer.expandAtCursor', () => expansion.show()));

    if (build === liveness.SOURCE_BUILD) {
        return;
    }

    const stateDir = liveness.defaultStateDir();
    try {
        hostRecord = await liveness.publishHost(stateDir, { build, version });
    } catch (error) {
        // The record serves the install script only; a state directory that cannot be written must not cost the user the language features.
        log.warn('host record not published: ' + String(error));
    }

    context.subscriptions.push(liveness.watchSignal({
        stateDir,
        build,
        intervalMs: SIGNAL_POLL_MS,
        onStale: (signalled) => {
            const enabled = vscode.workspace.getConfiguration('alamAnalyzer').get('development.reloadOnInstall', true);
            log.info('build ' + signalled + ' signalled; reload ' + (enabled ? 'requested' : 'disabled by configuration'));
            if (enabled) {
                void vscode.commands.executeCommand('workbench.action.reloadWindow');
            }
        },
    }));
}

/**
 * Deactivates the extension, retracting the host record.
 *
 * @returns {Promise<void>}
 */
async function deactivate() {
    if (hostRecord !== null) {
        const file = hostRecord;
        hostRecord = null;
        await liveness.retractHost(file);
    }
}

module.exports = { activate, deactivate };