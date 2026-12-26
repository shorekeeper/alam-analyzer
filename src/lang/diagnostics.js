'use strict';

/**
 * Positioned compiler diagnostics of the ALAM analyzer.
 *
 * A diagnostic carries a stable code from the code table of the language, a severity, a message, and a span. Lines and columns are one-based and columns count UTF-16 code units, which is the unit of both the compiler and the editor; the end of a span is exclusive. A diagnostic without a source position carries zero in all four coordinates. A diagnostic may carry 'related': positions that explain it, each with a span, a message, and, when the position lies in another file, that file; a diagnostic without such positions has no such member. Diagnostics and spans are frozen value objects.
 *
 * The module does not depend on the editor API.
 */

/** Severity of a diagnostic. The set is closed. */
const Severity = Object.freeze({

    /** The construct is rejected; the enclosing declaration does not load. */
    ERROR: 'error',

    /** The construct loads; the condition is reported for operator attention. */
    WARNING: 'warning',
});

/**
 * Creates a span.
 *
 * @param {number} line one-based line of the first character
 * @param {number} column one-based column of the first character
 * @param {number} endLine one-based line of the exclusive end
 * @param {number} endColumn one-based column of the exclusive end
 * @returns {{line: number, column: number, endLine: number, endColumn: number}} the frozen span
 */
function span(line, column, endLine, endColumn) {
    return Object.freeze({ line, column, endLine, endColumn });
}

/**
 * Renders a diagnostic in the canonical 'CODE line:col: message' form of the compiler.
 *
 * @param {{code: string, line: number, column: number, message: string}} diagnostic the diagnostic
 * @returns {string} the rendered line
 */
function render(diagnostic) {
    return diagnostic.code + ' ' + diagnostic.line + ':' + diagnostic.column + ': ' + diagnostic.message;
}

/**
 * Collecting diagnostic sink.
 *
 * Diagnostics are retained in report order. The error flag is monotonic: once an error is reported the collection never claims success again. An instance serves one analysis of one source.
 */
class Diagnostics {

    #all = [];
    #errors = false;

    /**
     * Accepts one diagnostic.
     *
     * @param {string} severity a member of {@link Severity}
     * @param {string} code stable diagnostic code
     * @param {{line: number, column: number, endLine: number, endColumn: number}} at the span of the offending construct
     * @param {string} message human-readable description
     * @param {Array<{span: object, message: string, file?: string}>} [related] positions that explain the diagnostic
     * @returns {void}
     */
    report(severity, code, at, message, related) {
        const diagnostic = { severity, code, line: at.line, column: at.column, endLine: at.endLine, endColumn: at.endColumn, message };
        if (related !== undefined && related.length > 0) {
            diagnostic.related = Object.freeze(related.map((entry) => Object.freeze({ ...entry })));
        }
        this.#all.push(Object.freeze(diagnostic));
        if (severity === Severity.ERROR) {
            this.#errors = true;
        }
    }

    /**
     * Reports an error.
     *
     * @param {string} code stable diagnostic code
     * @param {{line: number, column: number, endLine: number, endColumn: number}} at the span of the offending construct
     * @param {string} message human-readable description
     * @param {Array<{span: object, message: string, file?: string}>} [related] positions that explain the diagnostic
     * @returns {void}
     */
    error(code, at, message, related) {
        this.report(Severity.ERROR, code, at, message, related);
    }

    /**
     * Reports a warning.
     *
     * @param {string} code stable diagnostic code
     * @param {{line: number, column: number, endLine: number, endColumn: number}} at the span of the offending construct
     * @param {string} message human-readable description
     * @param {Array<{span: object, message: string, file?: string}>} [related] positions that explain the diagnostic
     * @returns {void}
     */
    warning(code, at, message, related) {
        this.report(Severity.WARNING, code, at, message, related);
    }

    /**
     * Returns the diagnostics in report order.
     *
     * @returns {ReadonlyArray<object>} a copy, so a caller cannot disturb the collection
     */
    all() {
        return this.#all.slice();
    }

    /**
     * Reports whether at least one error has been recorded.
     *
     * @returns {boolean} true once an error was reported
     */
    get hasErrors() {
        return this.#errors;
    }
}

module.exports = { Severity, Diagnostics, span, render };