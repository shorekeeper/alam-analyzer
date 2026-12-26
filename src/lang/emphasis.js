'use strict';

/**
 * Emphasis of the tokens of a unit: how harsh a measure is, how long a duration lasts, and which fields of a sanction are decided by its layout.
 *
 * A reader of many verdicts looks for the few that can do the most; the emphasis puts those on one scale of four levels, 'calm', 'notable', 'heavy', and 'terminal'. A measure is placed by its severity: the instantaneous reprimands are calm, the measures that restrict a connected player are notable, the dated removal is heavy, and the permanent one is terminal. A duration literal is placed by its span: up to an hour, up to a day, up to thirty days, and beyond. A duration inside the trigger of a rule is a window over which events accrue, not a term, and is left alone. The permanent term inside an escalation ladder is terminal. The constructor that forces a dry run is marked 'inert': what carries it applies nothing.
 *
 * A mark of level 'deferred' tells that a token does not mean what it spells, because the sanction is issued under a layout: the text of the layout key, which refers to a definition elsewhere; the permanent term of the duration field, which leaves the span to the layout; the ladder constructor of the escalation field, whose list is not transported; and a measure constructor that differs from the measure of the layout, which travels as a commutation. These marks come from what verification recorded, so they exist only in a verified unit, and the last of them only while the layouts are known. A token may carry a mark of the scale and a deferred mark.
 *
 * The module does not depend on the editor API.
 */

const { viewOf } = require('./binding');
const duration = require('./duration');
const { children } = require('./locate');
const { SEVERITY } = require('./measures');
const { TokenKind: K } = require('./tokens');

/** The levels a mark may carry. */
const LEVELS = Object.freeze(['calm', 'notable', 'heavy', 'terminal', 'inert', 'deferred']);

const HOUR = 3600000n;
const DAY = 24n * HOUR;

function measureLevel(name) {
    const severity = SEVERITY[name];
    return severity <= 1 ? 'calm' : severity <= 4 ? 'notable' : severity === 5 ? 'heavy' : 'terminal';
}

function spanLevel(millis) {
    return millis <= HOUR ? 'calm' : millis <= DAY ? 'notable' : millis <= 30n * DAY ? 'heavy' : 'terminal';
}

/** Returns the two-segment constructor path an expression is built on: the path itself, the callee of a positional construction, or the target of a construction by fields; null for anything else. */
function pathOf(node) {
    const path = node.kind === 'PathRef' ? node
        : node.kind === 'Call' ? node.callee
            : node.kind === 'RecordLit' ? node.target
                : null;
    return path !== null && path.kind === 'PathRef' && path.segments.length === 2 ? path : null;
}

function names(path, root, ctor) {
    return path.segments[0] === root && path.segments[1] === ctor;
}

/** Peels the branching constructs off a field: one expression per alternative. The peeling keeps its own work list, so its depth does not depend on the shape of the tree. */
function leavesOf(root) {
    const out = [];
    const work = [root];
    while (work.length > 0) {
        const e = work.pop();
        if (e.kind === 'Select') {
            work.push(e.otherwise, ...e.branches.map((b) => b.body));
        } else if (e.kind === 'Match') {
            work.push(...e.arms.map((arm) => arm.body));
        } else if (e.kind === 'Where') {
            work.push(e.body);
        } else {
            out.push(e);
        }
    }
    return out;
}

/** Marks the permanent terms that stand inside an escalation ladder. */
function markLadders(declarations, add) {
    const work = declarations.map((d) => [d, false]);
    while (work.length > 0) {
        const [node, inside] = work.pop();
        if (inside && node.kind === 'PathRef' && node.segments.length === 2 && names(node, 'Duration', 'Permanent')) {
            add(node.segmentAts[1], 'terminal');
        }
        const path = node.kind === 'PathRef' ? null : pathOf(node);
        const within = inside || (path !== null && names(path, 'Escalation', 'Steps'));
        for (const child of children(node)) {
            work.push([child.node, within]);
        }
    }
}

/** Marks what the layout of a sanction decides, from the layout uses verification recorded. */
function markDeferred(analysis, add) {
    const { tokens, verification, context, stamped } = analysis;
    if (!verification) {
        return;
    }
    const view = viewOf(context, { name: context.origin ?? '', ...stamped });
    for (const use of verification.uses) {
        const leaves = (name) => {
            const init = use.lit.fields.find((f) => f.name === name);
            return init === undefined ? [] : leavesOf(init.value);
        };
        for (const leaf of leaves('layout')) {
            if (leaf.kind === 'TextLit' && leaf.value.trim() !== '' && tokens.kind(leaf.at) === K.TEXT) {
                add(leaf.at, 'deferred');
            }
        }
        for (const leaf of leaves('duration')) {
            const path = pathOf(leaf);
            if (path !== null && names(path, 'Duration', 'Permanent')) {
                add(path.segmentAts[1], 'deferred');
            }
        }
        for (const leaf of leaves('escalation')) {
            const path = pathOf(leaf);
            if (path !== null && names(path, 'Escalation', 'Steps')) {
                add(path.segmentAts[1], 'deferred');
            }
        }
        // A layout that is not defined or cannot be judged has no measure to compare with.
        const bound = view === null ? [] : use.keys.map((key) => view.layouts.get(key)).filter((layout) => layout !== undefined && layout !== null);
        for (const leaf of bound.length === 0 ? [] : leaves('measure')) {
            const path = pathOf(leaf);
            if (path !== null && path.segments[0] === 'Measure' && bound.some((layout) => layout.measure !== path.segments[1])) {
                add(path.segmentAts[1], 'deferred');
            }
        }
    }
}

/**
 * Lists the emphasised tokens of a unit.
 *
 * @param {object} analysis an analysis result
 * @returns {Array<{line: number, column: number, length: number, level: string}>} the marks in source order, a deferred mark behind the mark of the scale on the same token; lines and columns are one-based, every mark lies on one line, and 'level' is a member of {@link LEVELS}
 */
function emphasis(analysis) {
    const { tokens, declarations, resolution } = analysis;
    const marks = [];
    const seen = new Set();
    const add = (at, level) => {
        const id = at + ':' + level;
        // One literal reached through several instantiations is recorded several times; a token is marked once per level. A token over several lines cannot be marked.
        if (!seen.has(id) && tokens.endLine(at) === tokens.line(at)) {
            seen.add(id);
            marks.push({ at, level });
        }
    };

    // Token ranges of the triggers of the rules, in source order.
    const windows = declarations.filter((d) => d.kind === 'Rule').map((d) => [d.trigger.first, d.trigger.last]);
    let w = 0;
    for (let i = 0; i < tokens.size; i++) {
        const kind = tokens.kind(i);
        if (kind === K.DURATION) {
            while (w < windows.length && windows[w][1] < i) {
                w++;
            }
            if (w < windows.length && windows[w][0] <= i) {
                continue;
            }
            add(i, spanLevel(duration.millis(tokens.lexeme(i))));
        } else if (kind === K.IDENT) {
            const symbol = resolution.symbolAt(i);
            if (symbol !== null && symbol.kind === 'constructor') {
                const { sum, ctor } = symbol.subject;
                if (sum.name === 'Measure' && Object.hasOwn(SEVERITY, ctor.name)) {
                    add(i, measureLevel(ctor.name));
                } else if (sum.name === 'DryRun' && ctor.name === 'Forced') {
                    add(i, 'inert');
                }
            }
        }
    }
    markLadders(declarations, add);
    markDeferred(analysis, add);

    const rank = (mark) => (mark.level === 'deferred' ? 1 : 0);
    return marks.sort((a, b) => a.at - b.at || rank(a) - rank(b)).map((mark) => ({
        line: tokens.line(mark.at), column: tokens.column(mark.at), length: tokens.end(mark.at) - tokens.start(mark.at), level: mark.level,
    }));
}

module.exports = { LEVELS, emphasis, leavesOf, pathOf };