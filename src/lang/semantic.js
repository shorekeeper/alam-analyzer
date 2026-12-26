'use strict';

/**
 * Semantic classification of the tokens of an analysed unit.
 *
 * Every token that denotes a symbol is classified by the kind of the symbol. The angle brackets that delimit a type-argument list, an event list, a template parameter list, or an instantiation argument list are classified as 'angleBracket', which tells them from the relational operators of the same spelling. The contextual words 'exclusive' and 'priority' are classified as keywords in the one position where they are reserved. A template name carries the modifier of its kind, 'guard' or 'verdict', and a function that reads the enforcement environment carries 'query'; the modifiers change no colour by themselves and exist for themes and user rules.
 *
 * The module does not depend on the editor API.
 */

const { children } = require('./locate');
const { TokenKind: K } = require('./tokens');

/** Token types a classification may carry. 'angleBracket' is contributed by the extension manifest; the rest are standard. */
const TOKEN_TYPES = Object.freeze([
    'namespace', 'class', 'enum', 'interface', 'struct', 'type', 'parameter', 'variable', 'property', 'enumMember', 'function',
    'keyword', 'angleBracket',
]);

/** Token modifiers a classification may carry. */
const TOKEN_MODIFIERS = Object.freeze(['declaration', 'readonly', 'defaultLibrary', 'guard', 'verdict', 'query']);

/** Token type of each symbol kind. */
const TYPE_OF_KIND = new Map([
    ['constant', 'variable'], ['matrix', 'variable'], ['binding', 'variable'], ['parameter', 'parameter'],
    ['template-parameter', 'parameter'], ['schema', 'struct'], ['record', 'struct'], ['transform', 'function'],
    ['template', 'function'], ['intrinsic', 'function'], ['function', 'function'], ['rule', 'class'], ['automaton', 'namespace'],
    ['event', 'interface'], ['sum', 'enum'], ['constructor', 'enumMember'], ['guard', 'enumMember'], ['type', 'type'],
    ['field', 'property'],
]);

/** Symbol kinds whose value never changes after its definition. */
const READONLY_KINDS = new Set(['constant', 'matrix', 'binding', 'template-parameter']);

const NO_MODIFIERS = Object.freeze([]);
const ANGLE = Object.freeze({ type: 'angleBracket', modifiers: NO_MODIFIERS });
const KEYWORD = Object.freeze({ type: 'keyword', modifiers: NO_MODIFIERS });

/**
 * Classifies the tokens of a unit.
 *
 * @param {object} analysis an analysis result
 * @returns {Array<{line: number, column: number, length: number, type: string, modifiers: ReadonlyArray<string>}>} one entry per classified token, in source order; lines and columns are one-based, and every entry lies on one line
 */
function semanticTokens(analysis) {
    const { tokens, declarations, resolution } = analysis;
    const marks = new Map();

    for (let i = 0; i < tokens.size; i++) {
        const symbol = resolution.symbolAt(i);
        if (symbol === null) {
            continue;
        }
        const modifiers = [];
        if (i === symbol.nameAt) {
            modifiers.push('declaration');
        }
        if (READONLY_KINDS.has(symbol.kind)) {
            modifiers.push('readonly');
        }
        // A symbol without a token here is built in, unless it stands for a declaration of an imported source.
        if (symbol.nameAt < 0 && !symbol.origin) {
            modifiers.push('defaultLibrary');
        }
        if (symbol.kind === 'template') {
            modifiers.push(symbol.templateKind === 'VERDICT' ? 'verdict' : 'guard');
        } else if (symbol.kind === 'guard') {
            modifiers.push('guard');
        } else if (symbol.kind === 'function') {
            modifiers.push('query');
        }
        marks.set(i, { type: TYPE_OF_KIND.get(symbol.kind), modifiers });
    }

    // A fused '>=' closes a list as well; it is one token of another class and stays unclassified.
    const angles = (open, close) => {
        if (tokens.kind(open) === K.LT) {
            marks.set(open, ANGLE);
        }
        if (tokens.kind(close) === K.GT) {
            marks.set(close, ANGLE);
        }
    };
    const lastOf = (nodes) => nodes[nodes.length - 1].last;

    const work = [...declarations];
    while (work.length > 0) {
        const node = work.pop();
        switch (node.kind) {
            case 'Rule':
                angles(node.first + 1, node.nameAt - 1);
                if (node.exclusive) {
                    marks.set(node.nameAt + 1, KEYWORD);
                }
                break;
            case 'Matrix':
            case 'Transform':
                angles(node.first + 1, node.nameAt - 1);
                break;
            case 'Template':
                angles(node.first + 1, lastOf(node.params) + 1);
                break;
            case 'TemplateSpec':
                angles(node.first + 1, node.first + 2);
                angles(node.nameAt + 1, lastOf(node.args) + 1);
                break;
            case 'Override':
                angles(node.eventAt - 1, node.eventAt + 1);
                break;
            case 'Priority':
                marks.set(node.first, KEYWORD);
                break;
            case 'NamedType':
                if (node.args.length > 0) {
                    angles(node.nameAt + 1, lastOf(node.args) + 1);
                }
                break;
            case 'Instantiate':
                angles(node.target.last + 1, lastOf(node.args) + 1);
                break;
            default:
                break;
        }
        for (const child of children(node)) {
            work.push(child.node);
        }
    }

    return [...marks.entries()].sort((a, b) => a[0] - b[0]).map(([i, mark]) => ({
        line: tokens.line(i), column: tokens.column(i), length: tokens.end(i) - tokens.start(i), type: mark.type, modifiers: mark.modifiers,
    }));
}

module.exports = { TOKEN_TYPES, TOKEN_MODIFIERS, semanticTokens };