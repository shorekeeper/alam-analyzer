'use strict';

/**
 * Folding ranges of a source, computed from its tokens alone.
 *
 * Two families are produced. A pair of matching brackets that spans several lines folds from the line of the opening bracket; a closing bracket that leads its line stays visible. A block comment over several lines, and a run of adjacent lines each holding nothing but a line comment, fold as comments. Working on tokens keeps folding available inside a declaration the parser abandoned.
 *
 * The module does not depend on the editor API.
 */

const { TokenKind: K } = require('./tokens');

/** Opening bracket class of each closing bracket class. */
const OPENER_OF = new Map([[K.RBRACE, K.LBRACE], [K.RPAREN, K.LPAREN], [K.RBRACKET, K.LBRACKET]]);
const OPENERS = new Set(OPENER_OF.values());

const LF = 10;
const STAR = 42;
const SLASH = 47;

function bracketFolds(tokens, add) {
    const open = [];
    for (let i = 0; i < tokens.size; i++) {
        const kind = tokens.kind(i);
        if (OPENERS.has(kind)) {
            open.push(i);
            continue;
        }
        const opener = OPENER_OF.get(kind);
        if (opener === undefined) {
            continue;
        }
        // The nearest opening bracket of the same shape is the partner; brackets left open above it are dropped, so one missing bracket does not unpair everything around it.
        let depth = open.length - 1;
        while (depth >= 0 && tokens.kind(open[depth]) !== opener) {
            depth--;
        }
        if (depth < 0) {
            continue;
        }
        const partner = open[depth];
        open.length = depth;
        const leads = i === 0 || tokens.endLine(i - 1) < tokens.line(i);
        add(tokens.line(partner), leads ? tokens.line(i) - 1 : tokens.line(i), 'region');
    }
}

/** Scans one run of trivia. 'own' tells whether nothing but whitespace precedes the cursor on its line. */
function scanTrivia(source, from, to, startLine, startsLine, add) {
    let line = startLine;
    let own = startsLine;
    let runStart = 0;
    let runEnd = 0;
    const flush = () => {
        if (runStart !== 0) {
            add(runStart, runEnd, 'comment');
        }
        runStart = 0;
    };
    let i = from;
    while (i < to) {
        const c = source.charCodeAt(i);
        const next = i + 1 < to ? source.charCodeAt(i + 1) : -1;
        if (c === LF) {
            line++;
            own = true;
            i++;
        } else if (c === SLASH && next === SLASH) {
            if (own && runStart !== 0 && line === runEnd + 1) {
                runEnd = line;
            } else {
                flush();
                if (own) {
                    runStart = line;
                    runEnd = line;
                }
            }
            const lineBreak = source.indexOf('\n', i);
            i = lineBreak < 0 || lineBreak > to ? to : lineBreak;
        } else if (c === SLASH && next === STAR) {
            flush();
            const openLine = line;
            const close = source.indexOf('*/', i + 2);
            const end = close < 0 || close + 2 > to ? to : close + 2;
            for (let k = i; k < end; k++) {
                if (source.charCodeAt(k) === LF) {
                    line++;
                }
            }
            add(openLine, line, 'comment');
            own = false;
            i = end;
        } else {
            i++;
        }
    }
    flush();
}

function commentFolds(tokens, add) {
    const source = tokens.source;
    let from = 0;
    let line = 1;
    let startsLine = true;
    // Trivia lies between consecutive tokens; the terminal EOF token closes the last run.
    for (let i = 0; i < tokens.size; i++) {
        scanTrivia(source, from, tokens.start(i), line, startsLine, add);
        from = tokens.end(i);
        line = tokens.endLine(i);
        startsLine = false;
    }
}

/**
 * Computes the folding ranges of a source.
 *
 * @param {import('./tokens').TokenBuffer} tokens the token buffer
 * @returns {Array<{startLine: number, endLine: number, kind: string}>} ranges with one-based inclusive lines, ordered by start line, at most one per start line; 'kind' is 'region' or 'comment'
 */
function folds(tokens) {
    const byStart = new Map();
    const add = (startLine, endLine, kind) => {
        if (endLine <= startLine) {
            return;
        }
        // Of several ranges opening on one line the widest is kept: an editor folds one range per line.
        const held = byStart.get(startLine);
        if (held === undefined || held.endLine < endLine) {
            byStart.set(startLine, { startLine, endLine, kind });
        }
    };
    bracketFolds(tokens, add);
    commentFolds(tokens, add);
    return [...byStart.values()].sort((a, b) => a.startLine - b.startLine);
}

module.exports = { folds };