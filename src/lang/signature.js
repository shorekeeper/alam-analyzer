'use strict';

/**
 * Signature of the application a position stands in: an intrinsic, a built-in function, a constructor, a transform, a matrix row, the parameter list of a template, or the application of a template instance.
 *
 * The lookup reads tokens, not the syntax tree: while an argument list is being typed its declaration does not parse, and the tokens before the position are all there is. Names are resolved against the declarations of the unit that did parse and against the built-in world; local names are not considered.
 *
 * A signature is a label with the character ranges of its parameters inside the label.
 *
 * The module does not depend on the editor API.
 */

const builtins = require('./builtins');
const { TokenKind: K } = require('./tokens');
const T = require('./types');

const OPENERS = new Set([K.LPAREN, K.LBRACE, K.LBRACKET]);
const CLOSERS = new Set([K.RPAREN, K.RBRACE, K.RBRACKET]);

/** Builds a signature from the text before the parameters, the parameters, and the text after them. */
function build(head, params, tail) {
    let label = head;
    const parameters = [];
    params.forEach((param, i) => {
        if (i > 0) {
            label += ', ';
        }
        parameters.push([label.length, label.length + param.length]);
        label += param;
    });
    return { label: label + tail, parameters };
}

/** Recovers the parameter ranges of a signature written out as text, such as those of the intrinsics. */
function parse(label) {
    const parameters = [];
    const open = label.indexOf('(');
    let depth = 0;
    let start = open + 1;
    for (let i = open; i < label.length; i++) {
        const c = label[i];
        if (c === '(') {
            depth++;
        } else if (c === ')') {
            depth--;
            if (depth === 0) {
                if (i > start) {
                    parameters.push([start, i]);
                }
                break;
            }
        } else if (c === ',' && depth === 1) {
            parameters.push([start, i]);
            start = i + 1;
            while (label[start] === ' ') {
                start++;
            }
        }
    }
    return { label, parameters };
}

function fieldTexts(fields) {
    return fields.map((f) => f.name + ': ' + T.show(f.type));
}

/** Returns the index of the first token that starts at or behind a position. The terminal EOF token always qualifies. */
function firstAtOrAfter(tokens, line, column) {
    let lo = 0;
    let hi = tokens.size - 1;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (tokens.line(mid) < line || (tokens.line(mid) === line && tokens.column(mid) < column)) {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    return lo;
}

/**
 * Finds the signatures of the application around a position.
 *
 * @param {object} analysis an analysis result
 * @param {number} line one-based line
 * @param {number} column one-based column
 * @returns {{signatures: Array<{label: string, parameters: Array<Array<number>>}>, activeSignature: number, activeParameter: number}|null} the signatures, the one whose arity admits the position, and the zero-based index of the argument the position stands in; null outside an application
 */
function signatureAt(analysis, line, column) {
    const { tokens, resolution } = analysis;
    const globalNamed = (name) => resolution.globals.find((g) => g.name === name) ?? null;

    /** Returns the template an opening angle instantiates, or null when the angle is a relational operator. */
    const templateAt = (angle) => {
        if (angle < 1 || tokens.kind(angle - 1) !== K.IDENT) {
            return null;
        }
        const symbol = globalNamed(tokens.lexeme(angle - 1));
        return symbol !== null && symbol.kind === 'template' ? symbol : null;
    };

    /** Returns the template whose argument list a closing angle ends, or null when the angle is a relational operator. */
    const instanceBefore = (close) => {
        let depth = 0;
        for (let j = close - 1; j >= 0; j--) {
            const kind = tokens.kind(j);
            if (CLOSERS.has(kind)) {
                depth++;
            } else if (OPENERS.has(kind)) {
                if (depth === 0) {
                    return null;
                }
                depth--;
            } else if (depth === 0 && kind === K.SEMI) {
                return null;
            } else if (depth === 0 && kind === K.LT) {
                const template = templateAt(j);
                if (template !== null) {
                    return template;
                }
            }
        }
        return null;
    };

    const rowSignature = (paren) => {
        let k = paren - 2;
        while (k >= 0 && tokens.kind(k) !== K.KW_MATRIX) {
            k--;
        }
        if (k < 0 || tokens.kind(k + 1) !== K.LT || tokens.kind(k + 2) !== K.IDENT) {
            return null;
        }
        const name = tokens.lexeme(k + 2);
        const schema = globalNamed(name);
        const type = schema !== null && schema.kind === 'schema' ? schema.type : builtins.typeNamed(name);
        return type !== null && type.tag === 'rec' ? [build('row(', fieldTexts(type.fields), ')')] : null;
    };

    /** Returns the signatures of what an opening parenthesis applies; null when nothing known is applied. */
    const applied = (paren) => {
        const before = tokens.kind(paren - 1);
        if (before === K.KW_ROW) {
            return rowSignature(paren);
        }
        const name = tokens.lexeme(paren - 1);
        if (paren >= 3 && tokens.kind(paren - 2) === K.COLONCOLON && tokens.kind(paren - 3) === K.IDENT) {
            const sum = builtins.sumByRoot(tokens.lexeme(paren - 3));
            const ctor = sum === null ? null : T.ctorOf(sum, name);
            return ctor === null ? null : [build(sum.name + '::' + ctor.name + '(', fieldTexts(ctor.fields), ')')];
        }
        // A declaration of the unit shadows an intrinsic and a built-in function of the same name.
        const symbol = globalNamed(name);
        if (symbol !== null) {
            return symbol.kind === 'transform'
                ? [build(name + '(', symbol.type.params.map(T.show), ') -> ' + T.show(symbol.type.result))]
                : null;
        }
        const intrinsic = builtins.intrinsic(name);
        if (intrinsic !== null) {
            return intrinsic.map(parse);
        }
        const fn = builtins.fn(name);
        return fn === null ? null : [build(name + '(', fn.params.map(T.show), ') -> ' + T.show(fn.result))];
    };

    const result = (signatures, commas) => {
        const fitting = signatures.findIndex((s) => s.parameters.length > commas);
        return { signatures, activeSignature: Math.max(0, fitting), activeParameter: commas };
    };

    let depth = 0;
    let commas = 0;
    // Separator counts taken at each closing angle met so far; an instantiation that opens further left gives its separators back.
    const closed = [];
    for (let i = firstAtOrAfter(tokens, line, column) - 1; i >= 0; i--) {
        const kind = tokens.kind(i);
        if (CLOSERS.has(kind)) {
            depth++;
            continue;
        }
        if (OPENERS.has(kind)) {
            if (depth > 0) {
                depth--;
                continue;
            }
            if (kind === K.LPAREN && i > 0) {
                const before = tokens.kind(i - 1);
                if (before === K.IDENT || before === K.KW_ROW) {
                    const signatures = applied(i);
                    return signatures === null ? null : result(signatures, commas);
                }
                if (before === K.GT) {
                    const template = instanceBefore(i - 1);
                    if (template !== null) {
                        const produced = template.templateKind === 'VERDICT' ? 'Sanction' : 'Bool';
                        return result([build(template.name + '<...>(', ['Event'], ') -> ' + produced)], commas);
                    }
                }
            }
            // Any other unmatched bracket is a group, a list, or a block around the position; the separators counted so far belong to it.
            commas = 0;
            closed.length = 0;
            continue;
        }
        if (depth > 0) {
            continue;
        }
        if (kind === K.SEMI) {
            return null;
        }
        if (kind === K.COMMA) {
            commas++;
        } else if (kind === K.GT) {
            closed.push(commas);
        } else if (kind === K.LT) {
            const template = templateAt(i);
            if (template === null) {
                continue;
            }
            if (closed.length > 0) {
                commas = closed.pop();
                continue;
            }
            const params = template.params.map((p) => T.show(p.type) + ' ' + p.name);
            return result([build(template.name + '<', params, '>')], commas);
        }
    }
    return null;
}

module.exports = { signatureAt };