'use strict';

/**
 * Completion proposals for a source position.
 *
 * While a name is being typed its declaration usually does not parse. The request therefore analyses a patched text: the word under the caret, or a stand-in identifier when there is none, completes the construct, and a field initializer in the making is given a value. The syntactic position is decided from the tokens before the word; what the position admits is read from the analysis of the patched text. Local names and the fields of a receiver are known only when the patched declaration parses and type checking reaches the position; global and built-in names are always known.
 *
 * A proposal carries a label, a kind from a closed set, and optionally a detail in the notation of the language, the name of the grammar production it starts, and a snippet body in the snippet syntax of the editor. Proposals are ordered by proximity: local names first, then declarations of the unit, then the built-in world.
 *
 * The module does not depend on the editor API.
 */

const { SUM_ROOTS, TYPE_NAMES } = require('../language');
const { analyze } = require('./analyze');
const builtins = require('./builtins');
const { defaultOf, constructedFields } = require('./construct');
const { signature } = require('./describe');
const { Diagnostics } = require('./diagnostics');
const grammar = require('./grammar');
const { lex } = require('./lexer');
const { pathAt } = require('./locate');
const { TokenKind: K } = require('./tokens');
const T = require('./types');

/** Identifier that stands in for the name about to be typed. */
const POINT = 'alam_completion_point';

const WORD_CHAR = /[A-Za-z0-9_]/;

const OPENERS = new Set([K.LPAREN, K.LBRACE, K.LBRACKET]);
const CLOSERS = new Set([K.RPAREN, K.RBRACE, K.RBRACKET]);

/** Tokens that may stand between an opening angle and a position inside its list of types or events. */
const ANGLE_INTERIOR = new Set([K.IDENT, K.COMMA, K.LBRACKET, K.RBRACKET, K.ARROW]);

/** Tokens after which an expression may start. */
const EXPRESSION_LEAD = new Set([
    K.ASSIGN, K.LPAREN, K.LBRACE, K.COMMA, K.SEMI, K.FATARROW, K.ARROW, K.PIPEPIPE, K.AMPAMP, K.EQEQ, K.BANGEQ, K.LT, K.GT, K.LE,
    K.GE, K.TILDE, K.PLUS, K.MINUS, K.STAR, K.SLASH, K.PERCENT, K.BANG, K.DOTDOT, K.KW_EXPAND, K.KW_WHERE,
]);

/** Kinds of the declarations an expression may name. */
const VALUE_KINDS = Object.freeze(['constant', 'matrix', 'transform', 'template', 'schema']);

function keyword(label, production) {
    return { label, kind: 'keyword', production };
}

function fieldTexts(fields) {
    return fields.map((f) => f.name + ': ' + T.show(f.type));
}

function ctorText(ctor) {
    return ctor.fields.length === 0 ? ctor.name : ctor.name + '(' + fieldTexts(ctor.fields).join(', ') + ')';
}

// ----------------------------------------------------------------------
// Snippets
// ----------------------------------------------------------------------

function escapeSnippet(text) {
    return text.replace(/[\\$}]/g, '\\$&');
}

function stop(index, text) {
    return text === '' ? '${' + index + '}' : '${' + index + ':' + escapeSnippet(text) + '}';
}

/** Renders the stop of a field: a choice among the nullary constructors of a sum that has several, a placeholder with the default otherwise. */
function fieldStop(index, type) {
    const options = type.tag === 'sum' ? type.ctors.filter((c) => c.fields.length === 0).map((c) => type.name + '::' + c.name) : [];
    // The options are paths of identifiers, which hold none of the characters a choice gives a meaning to.
    return options.length > 1 ? '${' + index + '|' + options.join(',') + '|}' : stop(index, defaultOf(type));
}

/** Renders one initializer line per field of a record, with the assignment signs aligned. */
function recordLines(rec, firstStop, indent) {
    const width = Math.max(...rec.fields.map((f) => f.name.length));
    return rec.fields.map((f, i) => indent + '.' + f.name.padEnd(width) + ' = ' + fieldStop(firstStop + i, f.type) + ',');
}

function recordSnippet(rec) {
    return {
        label: rec.name + ' { }',
        kind: 'snippet',
        detail: rec.name + ' { ' + rec.fields.map((f) => '.' + f.name).join(', ') + ' }',
        snippet: rec.name + ' {\n' + recordLines(rec, 1, '\t').join('\n') + '\n}',
    };
}

/** A rule whose every part is well typed as inserted, so the features that need a parsed declaration work inside it at once. */
const RULE_SNIPPET = Object.freeze({
    label: 'rule { }',
    kind: 'snippet',
    production: 'rule-decl',
    snippet: [
        'rule<' + stop(1, 'Chat') + '> ' + stop(2, 'name') + ' {',
        '\tcondition {',
        '\t\ttrigger = ' + stop(3, 'Trigger::Atomic') + ';',
        '\t\tguard   = ' + stop(4, 'Guard::Always') + ';',
        '\t}',
        '\t=> verdict = (e) -> Sanction {',
        ...recordLines(builtins.SANCTION, 5, '\t\t'),
        '\t};',
        '}',
    ].join('\n'),
});

const AUTOMATON_SNIPPET = Object.freeze({
    label: 'automaton { }',
    kind: 'snippet',
    production: 'automaton-decl',
    snippet: 'automaton ' + stop(1, 'name') + ' {\n\tuse ' + stop(2, 'rule_name') + ';\n}',
});

// ----------------------------------------------------------------------
// Token scans
// ----------------------------------------------------------------------

function offsetOf(text, line, column) {
    let offset = 0;
    for (let n = 1; n < line; n++) {
        const lineBreak = text.indexOf('\n', offset);
        if (lineBreak < 0) {
            return text.length;
        }
        offset = lineBreak + 1;
    }
    return Math.min(text.length, offset + column - 1);
}

/** Returns the index of the token that starts at an offset, or -1 when none does: the offset lies in a comment or inside another token. */
function tokenStartingAt(tokens, offset) {
    let lo = 0;
    let hi = tokens.size - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const start = tokens.start(mid);
        if (start === offset) {
            return mid;
        }
        if (start < offset) {
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }
    return -1;
}

/** Returns the index of the unclosed '<' at or before a token, or -1 when the tokens on the way cannot stand in a list of types or events. */
function openAngle(tokens, from) {
    let depth = 0;
    for (let j = from; j >= 0; j--) {
        const kind = tokens.kind(j);
        if (kind === K.GT) {
            depth++;
        } else if (kind === K.LT) {
            if (depth === 0) {
                return j;
            }
            depth--;
        } else if (!ANGLE_INTERIOR.has(kind)) {
            return -1;
        }
    }
    return -1;
}

/** Returns the index of the innermost bracket left open at or before a token, or -1 at the top level. */
function openBracket(tokens, from) {
    let depth = 0;
    for (let j = from; j >= 0; j--) {
        const kind = tokens.kind(j);
        if (CLOSERS.has(kind)) {
            depth++;
        } else if (OPENERS.has(kind)) {
            if (depth === 0) {
                return j;
            }
            depth--;
        }
    }
    return -1;
}

// ----------------------------------------------------------------------
// Proposals
// ----------------------------------------------------------------------

function fieldItems(fields, supplied) {
    return fields.filter((f) => !supplied.has(f.name)).map((f) => ({ label: f.name, kind: 'field', detail: T.show(f.type) }));
}

/** Lists the declarations of given kinds that stand before a token. */
function globalItems(analysis, k, kinds) {
    return analysis.resolution.globals.filter((g) => kinds.includes(g.kind) && g.nameAt < k)
        .map((g) => ({ label: g.name, kind: g.kind, detail: signature(analysis.tokens, g).split('\n')[0] }));
}

function eventItems() {
    return builtins.eventNames().map((name) => ({ label: name, kind: 'event', detail: '{ ' + fieldTexts(builtins.event(name).fields).join(', ') + ' }' }));
}

function typeItems(analysis, k) {
    return [
        ...TYPE_NAMES.map((name) => ({ label: name, kind: 'type' })),
        ...SUM_ROOTS.map((name) => ({ label: name, kind: 'sum' })),
        ...globalItems(analysis, k, ['schema']),
    ];
}

function declarationItems() {
    return [
        ...Object.entries(grammar.DECLARATION_KEYWORDS).map(([kind, production]) => keyword(kind.slice(3).toLowerCase(), production)),
        RULE_SNIPPET,
        AUTOMATON_SNIPPET,
    ];
}

function pathItems(tokens, k) {
    if (k < 2 || tokens.kind(k - 2) !== K.IDENT) {
        return [];
    }
    const root = tokens.lexeme(k - 2);
    if (root === 'Guard') {
        return [{ label: 'Always', kind: 'constructor', detail: 'Guard::Always: ' + T.show(builtins.ALWAYS_GUARD) }];
    }
    const sum = builtins.sumByRoot(root);
    return sum === null ? [] : sum.ctors.map((ctor) => ({ label: ctor.name, kind: 'constructor', detail: sum.name + '::' + ctorText(ctor) }));
}

/** Lists what a member name may be: a field of the receiver, or a transform to compose with it. */
function memberItems(analysis, k) {
    const chain = pathAt(analysis.declarations, k);
    const node = chain.length === 0 ? null : chain[chain.length - 1].node;
    if (node === null || node.kind !== 'Member' || node.nameAt !== k) {
        return [];
    }
    const receiver = analysis.types.typeOf(node.receiver);
    if (receiver === null) {
        return [];
    }
    if (receiver.tag === 'rec' || receiver.tag === 'event') {
        return fieldItems(receiver.fields, new Set());
    }
    if (receiver.tag === 'func' && receiver.params.length === 1 && receiver.effect === T.Effect.PURE) {
        return globalItems(analysis, k, ['transform']);
    }
    return [];
}

/** Lists the fields a construction or an update has not supplied yet. */
function initializerItems(analysis, k) {
    const chain = pathAt(analysis.declarations, k);
    if (chain.length < 2) {
        return [];
    }
    const init = chain[chain.length - 1].node;
    const owner = chain[chain.length - 2].node;
    if (init.kind !== 'FieldInit' || init.nameAt !== k) {
        return [];
    }
    let fields = null;
    if (owner.kind === 'With') {
        const base = analysis.types.typeOf(owner.base);
        fields = base !== null && base.tag === 'rec' ? base.fields : null;
    } else if (owner.kind === 'RecordLit') {
        fields = constructedFields(analysis, owner);
    }
    return fields === null ? [] : fieldItems(fields, new Set(owner.fields.filter((f) => f !== init).map((f) => f.name)));
}

/** Lists the local names visible at a token, innermost first. */
function localItems(analysis, k) {
    const { declarations, resolution } = analysis;
    const chain = pathAt(declarations, k);
    const found = [];
    const add = (name, at, kind) => {
        const symbol = resolution.symbolAt(at);
        const item = { label: name, kind };
        if (symbol !== null && symbol.type) {
            item.detail = T.show(symbol.type);
        }
        found.push(item);
    };
    for (let i = 0; i + 1 < chain.length; i++) {
        const node = chain[i].node;
        const inner = chain[i + 1];
        if (node.kind === 'Template' && (inner.role === 'constraints' || inner.role === 'body')) {
            node.params.forEach((p) => add(p.name, p.nameAt, 'template-parameter'));
        } else if (node.kind === 'TemplateSpec' && inner.role === 'body') {
            const primary = resolution.symbolAt(node.nameAt);
            if (primary !== null && primary.kind === 'template') {
                primary.params.forEach((p) => add(p.name, p.nameAt, 'template-parameter'));
            }
        } else if (node.kind === 'Lambda' && inner.role === 'body') {
            node.params.forEach((name, n) => add(name, node.paramAts[n], 'parameter'));
        } else if (node.kind === 'Where') {
            // The body sees every binding; the value of a binding sees the bindings before it.
            const visible = inner.role === 'body' ? node.bindings : node.bindings.slice(0, node.bindings.indexOf(inner.node));
            visible.forEach((b) => add(b.name, b.nameAt, 'binding'));
        }
    }
    return found.reverse();
}

function expressionItems(analysis, tokens, k, open) {
    const prev = tokens.kind(k - 1);
    const items = [
        ...localItems(analysis, k),
        ...globalItems(analysis, k, VALUE_KINDS),
        ...builtins.intrinsicNames().map((name) => ({ label: name, kind: 'intrinsic', detail: builtins.intrinsic(name)[0] })),
        ...builtins.functionNames().map((name) => {
            const fn = builtins.fn(name);
            return { label: name, kind: 'function', detail: name + '(' + fn.params.map(T.show).join(', ') + ') -> ' + T.show(fn.result) };
        }),
        ...SUM_ROOTS.map((name) => ({ label: name, kind: 'sum', detail: builtins.sumByRoot(name).ctors.map((c) => c.name).join(' | ') })),
        { label: 'Guard', kind: 'type', detail: 'Guard::Always' },
        { label: 'Sanction', kind: 'record' },
        { label: 'Layout', kind: 'record' },
        { label: 'Step', kind: 'type', detail: 'Step<E> { .guard }' },
        { label: 'Rule', kind: 'type', detail: 'Rule<E1, ..., En> { .trigger, .guard, .verdict }' },
        keyword('select', 'select-expr'),
        keyword('match', 'match-expr'),
        keyword('true', 'primary'),
        keyword('false', 'primary'),
    ];
    // The fallback of a select stands where a branch may start.
    if (open > 0 && tokens.kind(open) === K.LBRACE && tokens.kind(open - 1) === K.KW_SELECT && (prev === K.LBRACE || prev === K.COMMA)) {
        items.push(keyword('otherwise', 'select-expr'));
    }
    items.push(recordSnippet(builtins.SANCTION), recordSnippet(builtins.LAYOUT));
    return items;
}

/** Names the declaration a brace opens the body of, or null for a brace of an expression. */
function blockOwner(tokens, open) {
    const kindAt = (i) => (i >= 0 ? tokens.kind(i) : -1);
    const a = kindAt(open - 1);
    const b = kindAt(open - 2);
    if (a === K.KW_CONDITION) {
        return 'condition';
    }
    if (a !== K.IDENT) {
        return null;
    }
    if (b === K.KW_SCHEMA) {
        return 'schema';
    }
    if (b === K.KW_AUTOMATON || (b === K.COLON && kindAt(open - 3) === K.IDENT && kindAt(open - 4) === K.KW_AUTOMATON)) {
        return 'automaton';
    }
    // A rule name may be followed by the contextual word 'exclusive'.
    const close = b === K.GT ? open - 2 : b === K.IDENT && kindAt(open - 3) === K.GT ? open - 3 : -1;
    if (close >= 0) {
        const angle = openAngle(tokens, close - 1);
        const head = angle < 0 ? -1 : kindAt(angle - 1);
        return head === K.KW_MATRIX ? 'matrix' : head === K.KW_RULE ? 'rule' : null;
    }
    return null;
}

/** Decides the syntactic position of the word that is token k of the probe and lists what it admits. */
function itemsAt(base, probe, k, wordEnd, context) {
    const kindAt = (i) => (i >= 0 && i < probe.size ? probe.kind(i) : -1);
    const prev = kindAt(k - 1);
    let held = null;
    const analysed = () => (held ??= analyze(base, context));

    if (prev === K.DOT) {
        const before = kindAt(k - 2);
        if (before !== K.LBRACE && before !== K.COMMA) {
            return memberItems(analysed(), k);
        }
        // A field initializer needs a value to parse, and a separator when another initializer follows.
        const next = kindAt(k + 1);
        const tail = next === K.ASSIGN ? '' : ' = 0' + (next === K.DOT ? ',' : '');
        return initializerItems(analyze(base.slice(0, wordEnd) + tail + base.slice(wordEnd), context), k);
    }
    if (prev === K.COLONCOLON) {
        return pathItems(probe, k);
    }
    if (prev === K.KW_USE) {
        return globalItems(analysed(), k, ['rule']);
    }
    if (prev === K.COLON && kindAt(k - 2) === K.IDENT && kindAt(k - 3) === K.KW_AUTOMATON) {
        return globalItems(analysed(), k, ['automaton']);
    }
    // The arrow of a lambda follows a parenthesis; the arrow of a transform header follows a type.
    if (prev === K.KW_CONST || (prev === K.ARROW && kindAt(k - 2) !== K.RPAREN)) {
        return typeItems(analysed(), k);
    }
    if (prev === K.LT || prev === K.COMMA) {
        const angle = prev === K.LT ? k - 1 : openAngle(probe, k - 2);
        const owner = angle < 0 ? -1 : kindAt(angle - 1);
        if (owner === K.KW_RULE || owner === K.KW_OVERRIDE) {
            return eventItems();
        }
        if (owner === K.KW_MATRIX || owner === K.KW_TRANSFORM || owner === K.KW_TEMPLATE) {
            return typeItems(analysed(), k);
        }
        if (owner === K.IDENT && (probe.lexeme(angle - 1) === 'Step' || probe.lexeme(angle - 1) === 'Rule')) {
            return eventItems();
        }
    }
    if (prev === K.GT) {
        const angle = openAngle(probe, k - 2);
        const owner = angle < 0 ? -1 : kindAt(angle - 1);
        if (owner === K.KW_TEMPLATE) {
            const kinds = [keyword('verdict', 'template-kind'), keyword('guard', 'template-kind')];
            return angle === k - 2 ? kinds : [keyword('where', 'where-block'), ...kinds];
        }
        if (owner === K.KW_OVERRIDE) {
            return [keyword('use', 'override-item')];
        }
        if (owner === K.KW_RULE || owner === K.KW_MATRIX || owner === K.KW_TRANSFORM) {
            // The position names the declaration.
            return [];
        }
    }

    const open = openBracket(probe, k - 1);
    if (open < 0) {
        if (k === 0 || prev === K.SEMI || prev === K.RBRACE) {
            return declarationItems();
        }
    } else if (kindAt(open) === K.LBRACE && (prev === K.LBRACE || prev === K.SEMI)) {
        switch (blockOwner(probe, open)) {
            case 'schema': return typeItems(analysed(), k);
            case 'automaton': return [keyword('use', 'use-item'), keyword('override', 'override-item'), keyword('priority', 'priority-item')];
            case 'matrix': return [keyword('row', 'matrix-row')];
            case 'rule': return prev === K.LBRACE ? [keyword('condition', 'rule-decl')] : [];
            case 'condition': return [keyword(prev === K.LBRACE ? 'trigger' : 'guard', 'rule-decl')];
            default: break;
        }
    }
    return EXPRESSION_LEAD.has(prev) ? expressionItems(analysed(), probe, k, open) : [];
}

/**
 * Lists the completion proposals for a position.
 *
 * @param {string} text the source text
 * @param {number} line one-based line
 * @param {number} column one-based column
 * @param {object} [context] the analysis context of the unit, as the analysis entry point takes it
 * @returns {Array<{label: string, kind: string, detail?: string, production?: string, snippet?: string}>} the proposals in order of proximity; empty inside a comment, a text literal, or a number, and where a new name is being introduced
 */
function complete(text, line, column, context = {}) {
    const offset = offsetOf(text, line, column);
    let start = offset;
    while (start > 0 && WORD_CHAR.test(text[start - 1])) {
        start--;
    }
    let end = offset;
    while (end < text.length && WORD_CHAR.test(text[end])) {
        end++;
    }
    const word = text.slice(start, end);
    if (/^[0-9]/.test(word)) {
        return [];
    }
    const name = word === '' ? POINT : word;
    const base = text.slice(0, start) + name + text.slice(end);
    const probe = lex(base, new Diagnostics());
    const k = tokenStartingAt(probe, start);
    // No token of its own means the word lies in a comment or inside a literal.
    if (k < 0 || probe.end(k) !== start + name.length) {
        return [];
    }
    // A nearer name shadows a farther one of the same spelling; a snippet stands beside the name it expands.
    const seen = new Set();
    return itemsAt(base, probe, k, start + name.length, context).filter((item) => {
        if (item.label === POINT) {
            return false;
        }
        if (item.kind === 'snippet') {
            return true;
        }
        if (seen.has(item.label)) {
            return false;
        }
        seen.add(item.label);
        return true;
    });
}

module.exports = { complete };