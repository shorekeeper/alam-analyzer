'use strict';

/**
 * Description of a source position: the symbol a name denotes, the token, its decoded value, the node that holds it, the chain of enclosing nodes, and the grammar productions in play.
 *
 * The result holds source text and technical values only: signatures, class names, production names, identifiers, numbers. Presentation and the labels around them belong to the caller.
 *
 * The module does not depend on the editor API.
 */

const { signature, documentation } = require('./describe');
const duration = require('./duration');
const grammar = require('./grammar');
const { tokenAt, pathAt, spanOf } = require('./locate');
const { TokenKind: K } = require('./tokens');
const T = require('./types');

/** Kinds of the symbols a top-level declaration defines; only these carry a documenting comment. */
const DECLARED_KINDS = new Set(['constant', 'schema', 'matrix', 'transform', 'template', 'rule', 'automaton']);

/** Returns the name a node is known by in a path, or the empty text. */
function nameOf(node) {
    if (node.kind === 'PathRef' || node.kind === 'PathPat') {
        return node.segments.join('::');
    }
    if (node.kind === 'Member' || node.kind === 'FieldInit') {
        return '.' + node.name;
    }
    if (node.kind === 'Use' || node.kind === 'Override') {
        return node.rule;
    }
    return typeof node.name === 'string' ? node.name : '';
}

/** Renders the decoded value of a literal token where it says more than the lexeme does; null otherwise. */
function valueOf(tokens, index) {
    const lexeme = tokens.lexeme(index);
    switch (tokens.kind(index)) {
        case K.DURATION: {
            const millis = duration.millis(lexeme);
            const canonical = duration.format(millis);
            return String(millis) + ' ms' + (canonical === lexeme ? '' : ' = ' + canonical);
        }
        case K.TEXT:
            // The length is the one the length() and substring() intrinsics count in.
            return 'length() = ' + tokens.textValue(index).length;
        case K.INT: {
            const canonical = tokens.intValue(index).toString();
            return canonical === lexeme ? null : canonical;
        }
        case K.REAL: {
            const canonical = String(tokens.realValue(index));
            return canonical === lexeme ? null : canonical;
        }
        default:
            return null;
    }
}

/** Describes the rule a rule-identifier token cites; null for another token, an unknown registry, or a rule the registry does not hold. */
function ruleOf(analysis, index) {
    const { tokens, context } = analysis;
    if (tokens.kind(index) !== K.RULE_ID || !context.rules) {
        return null;
    }
    const rule = context.rules.get(tokens.lexeme(index));
    return rule === undefined ? null : Object.freeze({ id: rule.id, text: rule.text, limitation: rule.limitation });
}

/** Returns what verification established about the sanction field a token names; null for another token and for a field verification did not reach. */
function verifiedOf(analysis, chain, index) {
    const innermost = chain.length === 0 ? null : chain[chain.length - 1].node;
    if (innermost === null || innermost.kind !== 'FieldInit' || innermost.nameAt !== index || !analysis.verification) {
        return null;
    }
    const fact = analysis.verification.factOf(innermost);
    return fact === null ? null : Object.freeze({ alternatives: Object.freeze(fact.alternatives), dynamic: fact.dynamic });
}

/** Describes the symbol a token denotes; null for a token that names nothing. */
function symbolOf(analysis, index) {
    const { tokens, resolution } = analysis;
    const symbol = resolution.symbolAt(index);
    if (symbol === null) {
        return null;
    }
    const declared = symbol.nameAt >= 0;
    const origin = symbol.origin ?? null;
    let documented = null;
    if (origin !== null) {
        documented = symbol.documentationText ?? null;
    } else if (DECLARED_KINDS.has(symbol.kind)) {
        documented = documentation(tokens, symbol.node);
    }
    return Object.freeze({
        kind: symbol.kind,
        name: symbol.name,
        signature: signature(tokens, symbol),
        definition: declared ? tokens.span(symbol.nameAt) : origin === null ? null : origin.span,
        file: origin === null ? null : origin.path,
        // The defining occurrence is not a reference.
        references: symbol.refs.length - (declared ? 1 : 0),
        documentation: documented,
    });
}

/**
 * Describes a position.
 *
 * @param {object} analysis an analysis result
 * @param {number} line one-based line
 * @param {number} column one-based column
 * @returns {object|null} null when the position holds no token; otherwise 'symbol' (kind, name, signature, definition span or null, the import path of the defining source or null for a definition of this unit, reference count, and documenting comment or null; null for a token that names nothing), 'type' (the type of the innermost expression around the token, or null where type checking established none), 'rule' (identifier, text, and limitation period of the rule a rule-identifier token cites, or null), 'verified' (for the name of a field of a sanction literal reached from a verdict: the statically known alternatives of the field and whether an alternative depends on the event; null otherwise), 'token' (index, class name, span), 'value' (text or null), 'productions' (names, most specific first), 'node' (production, span, and token count of the innermost node, or null inside an abandoned declaration), and 'path' (role, production, and name per enclosing node, outermost first)
 */
function inspect(analysis, line, column) {
    const { tokens, declarations } = analysis;
    const index = tokenAt(tokens, line, column, false);
    if (index < 0) {
        return null;
    }
    const chain = pathAt(declarations, index);
    const path = chain.map((step) => Object.freeze({
        role: step.role, production: grammar.productionOf(step.node), name: nameOf(step.node),
    }));

    const productions = [];
    const add = (name) => {
        if (name !== undefined && !productions.includes(name)) {
            productions.push(name);
        }
    };
    if (chain.length === 0) {
        add(grammar.DECLARATION_KEYWORDS[tokens.kindName(index)]);
    } else {
        const innermost = chain[chain.length - 1].node;
        // The constraint block of a template is not a node of its own; its keyword is the one token that identifies it.
        if (innermost.kind === 'Template' && tokens.kind(index) === K.KW_WHERE) {
            add('where-block');
        }
        add(path[path.length - 1].production);
        if (path.length > 1) {
            add(path[path.length - 2].production);
        }
    }

    let node = null;
    if (chain.length > 0) {
        const innermost = chain[chain.length - 1].node;
        node = Object.freeze({
            production: path[path.length - 1].production,
            span: spanOf(tokens, innermost.first, innermost.last),
            tokens: innermost.last - innermost.first + 1,
        });
    }
    const typed = chain.length === 0 ? null : analysis.types.typeOf(chain[chain.length - 1].node);
    return Object.freeze({
        symbol: symbolOf(analysis, index),
        type: typed === null ? null : T.show(typed),
        rule: ruleOf(analysis, index),
        verified: verifiedOf(analysis, chain, index),
        token: Object.freeze({ index, kind: tokens.kindName(index), span: tokens.span(index) }),
        value: valueOf(tokens, index),
        productions,
        node,
        path,
    });
}

module.exports = { inspect };