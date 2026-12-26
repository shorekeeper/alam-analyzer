'use strict';

/**
 * Documentation of diagnostic codes as documents of the editor.
 *
 * The module is a thin adapter over {@link module:lang/codes}: each code has an address under a scheme of its own, and the document behind the address is the page of the code. A diagnostic carries the address as the target of its code, so the page opens from the problem itself.
 */

const vscode = require('vscode');
const codes = require('./lang/codes');

const SCHEME = 'alam-code';

/**
 * Returns the address of the page of a code.
 *
 * @param {string} code a diagnostic code
 * @returns {vscode.Uri} the address
 */
function uriOf(code) {
    return vscode.Uri.from({ scheme: SCHEME, path: '/' + code + '.md' });
}

/**
 * Registers the documents of the code pages.
 *
 * @param {vscode.ExtensionContext} context the extension context, which owns the registration
 * @returns {void}
 */
function register(context) {
    context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(SCHEME, {
        provideTextDocumentContent: (uri) => codes.render(uri.path.replace(/^\//, '').replace(/\.md$/, '')) ?? '',
    }));
}

module.exports = { register, uriOf };