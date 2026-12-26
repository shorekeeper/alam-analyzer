'use strict';

/**
 * Analysis results of open documents, shared by every editor feature.
 *
 * A result is held per document object and is valid for one document version and one generation of {@link module:project}, so the features that ask about the same state share one analysis, and a change of an imported source or of the rule file makes the result lapse. The holder is weak: a closed document releases its result with itself.
 */

const { analyze } = require('./lang/analyze');
const project = require('./project');

const held = new WeakMap();

/**
 * Returns the analysis of the current text of a document.
 *
 * @param {import('vscode').TextDocument} document the document
 * @returns {object} the analysis result
 */
function analysisOf(document) {
    const generation = project.generation();
    const entry = held.get(document);
    if (entry !== undefined && entry.version === document.version && entry.generation === generation) {
        return entry.analysis;
    }
    const analysis = analyze(document.getText(), project.contextOf(document));
    held.set(document, { version: document.version, generation, analysis });
    return analysis;
}

module.exports = { analysisOf };