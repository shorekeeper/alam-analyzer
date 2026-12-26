'use strict';

/**
 * Quick fixes for the diagnostics of an analysed unit.
 *
 * A fix is decided by the code of a diagnostic and by the tokens and the tree at its position, never by its message. It carries a title key from a closed set with the arguments of the title, the edits that make it, the code it answers, and the diagnostic itself. An edit replaces a span with a text; one edit of a fix may carry 'cursor', the offset inside its text where the caret belongs afterwards.
 *
 * Every fix leaves a unit that reports no error the fix introduced. Where that takes a value nobody stated, the value is one that is known to check: a missing field receives a well-typed expression or the fix is withheld, and a missing fallback branch or arm repeats the body of the last one, which is the one expression known to have the type of the construct while its declaration does not parse or check.
 *
 * Fixes by code: E005 adds the missing fields of a construction; P019 adds the 'otherwise' branch of a select, from tokens alone, since the declaration was abandoned; E011 adds a wildcard arm to a match and, over a sum of nullary constructors, alternatively one arm per constructor not covered; E019 between Int and Real wraps the Int operand in to_real() or the Real operand in round(); W003 adds the rule to an automaton declared after it, one fix per automaton; R013 adds Annotation::Depart with an empty ground to the annotation list of the sanction.
 *
 * The module does not depend on the editor API.
 */

const { expressionOf, constructedFields } = require('./construct');
const { span } = require('./diagnostics');
const { tokenAt, pathAt } = require('./locate');
const { TokenKind: K } = require('./tokens');

const OPENERS = new Set([K.LPAREN, K.LBRACE, K.LBRACKET]);
const CLOSERS = new Set([K.RPAREN, K.RBRACE, K.RBRACKET]);

// ----------------------------------------------------------------------
// Layout of inserted text
// ----------------------------------------------------------------------

/** Returns the leading whitespace of the line a token starts on. */
function indentOf(tokens, index) {
    const lineStart = tokens.start(index) - tokens.column(index) + 1;
    return /^[ \t]*/.exec(tokens.source.slice(lineStart, tokens.start(index)))[0];
}

/** Returns an indentation one level deeper, in the unit the given one is written in. */
function deeper(indent) {
    return indent + (indent.includes('\t') ? '\t' : '    ');
}

/** Reports whether a token is the first one on its line. */
function leads(tokens, index) {
    return index === 0 || tokens.endLine(index - 1) < tokens.line(index);
}

/** Returns the empty span directly behind a token. */
function after(tokens, index) {
    return span(tokens.endLine(index), tokens.endColumn(index), tokens.endLine(index), tokens.endColumn(index));
}

/** Returns the empty span directly before a token. */
function before(tokens, index) {
    return span(tokens.line(index), tokens.column(index), tokens.line(index), tokens.column(index));
}

/**
 * Builds the edit that adds items to a brace-delimited, comma-separated list, in the layout the list is written in: one item per line when its closing brace stands on a line of its own, on the line of the list otherwise. A trailing comma is written exactly when the list had one or was empty over several lines.
 *
 * @param {import('./tokens').TokenBuffer} tokens the token buffer
 * @param {number} open index of the opening brace
 * @param {number} last index of the last token of the last present item, or of the opening brace for an empty list
 * @param {function(boolean): Array<string>} render yields the item texts, given whether they stand one per line
 * @returns {{span: object, text: string}|null} the edit, or null when the tokens behind the last item do not close the list
 */
function addItems(tokens, open, last, render) {
    const empty = last === open;
    const comma = !empty && tokens.kind(last + 1) === K.COMMA;
    const end = comma ? last + 1 : last;
    const close = end + 1;
    if (tokens.kind(close) !== K.RBRACE) {
        return null;
    }
    const multiline = tokens.line(close) > tokens.endLine(end);
    const items = render(multiline);
    if (multiline) {
        // The items follow the indentation of the first present item where that item leads its line; elsewhere they stand one level below the line of the brace.
        const inner = open + 1;
        const indent = !empty && leads(tokens, inner) ? indentOf(tokens, inner) : deeper(indentOf(tokens, open));
        const closed = empty || comma;
        return { span: after(tokens, end), text: (closed ? '' : ',') + '\n' + indent + items.join(',\n' + indent) + (closed ? ',' : '') };
    }
    if (empty) {
        return {
            span: span(tokens.endLine(open), tokens.endColumn(open), tokens.line(close), tokens.column(close)),
            text: ' ' + items.join(', ') + ' ',
        };
    }
    return { span: after(tokens, end), text: (comma ? ' ' : ', ') + items.join(', ') };
}

// ----------------------------------------------------------------------
// Lookup
// ----------------------------------------------------------------------

/** Finds the innermost node around the position of a diagnostic that a predicate accepts; returns the node, the token at the position, and the chain down to the node, or null. */
function nodeAt(analysis, diagnostic, accept) {
    const index = tokenAt(analysis.tokens, diagnostic.line, diagnostic.column, false);
    if (index < 0) {
        return null;
    }
    const chain = pathAt(analysis.declarations, index);
    for (let i = chain.length - 1; i >= 0; i--) {
        if (accept(chain[i].node, index)) {
            return { node: chain[i].node, index, chain: chain.slice(0, i + 1) };
        }
    }
    return null;
}

/** Describes the position a chain of nodes leads to, for the generation of expressions: the subject of the innermost visible event, and a rule that is valid to cite. */
function scopeOf(analysis, chain) {
    const { resolution, context } = analysis;
    // Local names in order of visibility, each with whether it holds an event; a nearer name of the same spelling replaces a farther one.
    const visible = new Map();
    const note = (name, at) => {
        const symbol = resolution.symbolAt(at);
        visible.delete(name);
        visible.set(name, symbol !== null && Boolean(symbol.type) && symbol.type.tag === 'event');
    };
    for (let i = 0; i + 1 < chain.length; i++) {
        const node = chain[i].node;
        const inner = chain[i + 1];
        if (node.kind === 'Lambda' && inner.role === 'body') {
            node.params.forEach((name, n) => note(name, node.paramAts[n]));
        } else if (node.kind === 'Where') {
            const shown = inner.role === 'body' ? node.bindings : node.bindings.slice(0, Math.max(0, node.bindings.indexOf(inner.node)));
            shown.forEach((b) => note(b.name, b.nameAt));
        }
    }
    let account = null;
    for (const [name, isEvent] of visible) {
        if (isEvent) {
            account = name + '.subject';
        }
    }
    // With a registry at hand only a rule it holds may be cited; without one no citation is checked.
    const rules = context.rules;
    return { account, rule: rules instanceof Map && rules.size > 0 ? rules.keys().next().value : 'P.1.1' };
}

function fix(title, args, edits, diagnostic) {
    return { title, args, edits, code: diagnostic.code, diagnostic };
}

// ----------------------------------------------------------------------
// Fixes
// ----------------------------------------------------------------------

/** E005: adds the missing fields of a construction, each with a well-typed value, aligned with the fields present. */
function missingFields(analysis, diagnostic) {
    const hit = nodeAt(analysis, diagnostic, (node, index) => node.kind === 'RecordLit' && node.at === index);
    if (hit === null) {
        return [];
    }
    const lit = hit.node;
    const declared = constructedFields(analysis, lit);
    if (declared === null) {
        return [];
    }
    const missing = declared.filter((f) => !lit.fields.some((given) => given.name === f.name));
    if (missing.length === 0) {
        return [];
    }
    const scope = scopeOf(analysis, hit.chain);
    const values = missing.map((f) => expressionOf(f.type, scope));
    if (values.includes(null)) {
        return [];
    }
    const { tokens } = analysis;
    const last = lit.fields.length === 0 ? lit.at : lit.fields[lit.fields.length - 1].last;
    const edit = addItems(tokens, lit.at, last, (multiline) => {
        if (!multiline) {
            return missing.map((f, i) => '.' + f.name + ' = ' + values[i]);
        }
        // The assignment signs line up with those already written: the width of a present field is the distance from its name to its sign.
        const widths = lit.fields.map((f) => (tokens.line(f.nameAt + 1) === tokens.line(f.nameAt)
            ? tokens.column(f.nameAt + 1) - tokens.column(f.nameAt) - 1
            : f.name.length));
        const width = Math.max(...missing.map((f) => f.name.length), ...widths);
        return missing.map((f, i) => '.' + f.name.padEnd(width) + ' = ' + values[i]);
    });
    return edit === null ? [] : [fix('add-fields', [missing.map((f) => '.' + f.name).join(', ')], [edit], diagnostic)];
}

/** P019: adds the 'otherwise' branch of a select. The declaration was abandoned by the parser, so the select is read from its tokens. */
function otherwiseBranch(analysis, diagnostic) {
    const { tokens } = analysis;
    const select = tokenAt(tokens, diagnostic.line, diagnostic.column, false);
    if (select < 0 || tokens.kind(select) !== K.KW_SELECT || tokens.kind(select + 1) !== K.LBRACE) {
        return [];
    }
    const open = select + 1;
    // The code is reported only for a select that parsed up to its closing brace, so between the braces the arrows outside nested brackets are exactly the arrows of its branches.
    let depth = 0;
    let arrow = -1;
    let close = -1;
    for (let i = open + 1; i < tokens.size; i++) {
        const kind = tokens.kind(i);
        if (OPENERS.has(kind)) {
            depth++;
        } else if (CLOSERS.has(kind)) {
            if (depth === 0) {
                close = kind === K.RBRACE ? i : -1;
                break;
            }
            depth--;
        } else if (depth === 0 && kind === K.FATARROW) {
            arrow = i;
        }
    }
    if (close < 0 || arrow < 0) {
        return [];
    }
    const last = tokens.kind(close - 1) === K.COMMA ? close - 2 : close - 1;
    if (last <= arrow) {
        return [];
    }
    const body = tokens.text(arrow + 1, last);
    const edit = addItems(tokens, open, last, () => ['otherwise => ' + body]);
    return edit === null ? [] : [fix('add-otherwise', [], [edit], diagnostic)];
}

/** E011: adds a wildcard arm to a match; over a sum whose constructors are all nullary, alternatively one arm per constructor not covered. */
function matchArms(analysis, diagnostic) {
    const hit = nodeAt(analysis, diagnostic, (node, index) => node.kind === 'Match' && node.first === index);
    if (hit === null || hit.node.arms.length === 0) {
        return [];
    }
    const match = hit.node;
    const { tokens, types } = analysis;
    const open = match.arms[0].first - 1;
    if (tokens.kind(open) !== K.LBRACE) {
        return [];
    }
    const lastArm = match.arms[match.arms.length - 1];
    const body = tokens.text(lastArm.body.first, lastArm.body.last);
    const out = [];
    const wildcard = addItems(tokens, open, lastArm.last, () => ['_ => ' + body]);
    if (wildcard !== null) {
        out.push(fix('add-wildcard', [], [wildcard], diagnostic));
    }
    // A constructor with fields cannot be named by a pattern, so over a sum that has one only the wildcard makes the match total.
    const subject = types.typeOf(match.subject);
    if (subject !== null && subject.tag === 'sum' && subject.ctors.every((ctor) => ctor.fields.length === 0)) {
        const covered = new Set(match.arms
            .filter((arm) => arm.guard === null && arm.pattern.kind === 'PathPat' && arm.pattern.segments.length === 2)
            .map((arm) => arm.pattern.segments[1]));
        const open_ = subject.ctors.filter((ctor) => !covered.has(ctor.name));
        const arms = open_.length === 0 ? null : addItems(tokens, open, lastArm.last, () => open_.map((ctor) => subject.name + '::' + ctor.name + ' => ' + body));
        if (arms !== null) {
            out.push(fix('add-arms', [open_.map((ctor) => ctor.name).join(', ')], [arms], diagnostic));
        }
    }
    return out;
}

/** Builds the edits that wrap the source of a node in the application of a function. */
function wrap(tokens, node, name) {
    return [{ span: before(tokens, node.first), text: name + '(' }, { span: after(tokens, node.last), text: ')' }];
}

/** E019 between Int and Real: converts the Int operand with to_real(), or the Real operand with round(). */
function conversions(analysis, diagnostic) {
    const hit = nodeAt(analysis, diagnostic, (node, index) => node.kind === 'Binary' && node.at === index);
    if (hit === null) {
        return [];
    }
    const { tokens, types } = analysis;
    const left = types.typeOf(hit.node.left);
    const right = types.typeOf(hit.node.right);
    if (left === null || right === null) {
        return [];
    }
    const is = (type, name) => type.tag === 'prim' && type.name === name;
    let int;
    let real;
    if (is(left, 'Int') && is(right, 'Real')) {
        int = hit.node.left;
        real = hit.node.right;
    } else if (is(left, 'Real') && is(right, 'Int')) {
        int = hit.node.right;
        real = hit.node.left;
    } else {
        return [];
    }
    return [fix('wrap-to-real', [], wrap(tokens, int, 'to_real'), diagnostic), fix('wrap-round', [], wrap(tokens, real, 'round'), diagnostic)];
}

/** W003: adds the rule to an automaton. Only an automaton declared after the rule can name it, so the others are not offered. */
function membership(analysis, diagnostic) {
    const { tokens, declarations } = analysis;
    const index = tokenAt(tokens, diagnostic.line, diagnostic.column, false);
    const rule = declarations.find((d) => d.kind === 'Rule' && d.nameAt === index);
    if (rule === undefined) {
        return [];
    }
    const item = 'use ' + rule.name + ';';
    const out = [];
    for (const automaton of declarations) {
        if (automaton.kind !== 'Automaton' || automaton.first < rule.last) {
            continue;
        }
        const close = automaton.last;
        if (tokens.kind(close) !== K.RBRACE) {
            continue;
        }
        let text;
        if (tokens.line(close) > tokens.endLine(close - 1)) {
            const inner = (automaton.parent === null ? automaton.nameAt : automaton.parentAt) + 2;
            const indent = inner < close && leads(tokens, inner) ? indentOf(tokens, inner) : deeper(indentOf(tokens, automaton.first));
            text = '\n' + indent + item;
        } else {
            // Braces written without a space between them receive one on either side of the item.
            text = ' ' + item + (tokens.end(close - 1) === tokens.start(close) ? ' ' : '');
        }
        out.push(fix('add-use', [rule.name, automaton.name], [{ span: after(tokens, close - 1), text }], diagnostic));
    }
    return out;
}

/** R013: adds Annotation::Depart with an empty ground to the annotation list of the sanction; the caret belongs between the quotes, where the ground is stated. */
function departure(analysis, diagnostic) {
    const hit = nodeAt(analysis, diagnostic, (node, index) => node.kind === 'RecordLit' && node.at === index);
    if (hit === null) {
        return [];
    }
    const field = hit.node.fields.find((f) => f.name === 'annotations');
    if (field === undefined || field.value.kind !== 'ListLit') {
        return [];
    }
    const list = field.value;
    const last = list.items.length === 0 ? list.at : list.items[list.items.length - 1].last;
    const edit = addItems(analysis.tokens, list.at, last, () => ['Annotation::Depart("")']);
    return edit === null ? [] : [fix('add-depart', [], [{ ...edit, cursor: edit.text.indexOf('""') + 1 }], diagnostic)];
}

const HANDLERS = new Map([
    ['E005', missingFields], ['P019', otherwiseBranch], ['E011', matchArms], ['E019', conversions], ['W003', membership], ['R013', departure],
]);

function precedes(line, column, otherLine, otherColumn) {
    return line < otherLine || (line === otherLine && column < otherColumn);
}

/** Reports whether the span of a diagnostic and a range share a position; touching ends count, so a caret at either end of a diagnostic selects it. */
function touches(diagnostic, range) {
    return !precedes(diagnostic.endLine, diagnostic.endColumn, range.line, range.column)
        && !precedes(range.endLine, range.endColumn, diagnostic.line, diagnostic.column);
}

/**
 * Lists the fixes for the diagnostics that touch a range.
 *
 * @param {object} analysis an analysis result
 * @param {{line: number, column: number, endLine: number, endColumn: number}} range one-based range; an empty range is a caret
 * @returns {Array<{title: string, args: Array<string>, edits: Array<{span: object, text: string, cursor?: number}>, code: string, diagnostic: object}>} the fixes, in the order of their diagnostics; 'title' is one of 'add-fields', 'add-otherwise', 'add-wildcard', 'add-arms', 'wrap-to-real', 'wrap-round', 'add-use', 'add-depart'; the edits of one fix do not overlap
 */
function fixes(analysis, range) {
    const out = [];
    for (const diagnostic of analysis.diagnostics) {
        const handler = HANDLERS.get(diagnostic.code);
        if (handler !== undefined && touches(diagnostic, range)) {
            out.push(...handler(analysis, diagnostic));
        }
    }
    return out;
}

module.exports = { fixes };