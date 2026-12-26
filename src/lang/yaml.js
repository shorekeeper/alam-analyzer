'use strict';

/**
 * Reader of the subset of YAML the configuration files of the plugin are written in.
 *
 * Understood: block mappings, block sequences, a mapping that opens on the line of a sequence dash, flow sequences and flow mappings on one line, plain and quoted scalars, block scalars, and comments. Not understood: flow collections over several lines, anchors, aliases, tags, and documents after the first. A mapping is a Map in file order, a sequence is an array, and a scalar is its text; no scalar is converted to a number or a boolean, and an absent value is null.
 *
 * Reading is total: no input makes it throw. What it does not understand is skipped or read as text.
 *
 * The module does not depend on the editor API.
 */

/** Deepest admitted nesting of blocks and of flow collections; deeper content is read as null or as text. */
const MAX_DEPTH = 64;

const KEY = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s:][^:]*?)\s*:(?:\s+(.*))?$/;

/** Characters after which a quote opens a quoted scalar; elsewhere a quote is part of a plain scalar. */
const QUOTE_LEAD = ':,[{-';

/** Cuts the comment off a line. A hash opens a comment at the line start or behind whitespace, outside quoted scalars. */
function stripComment(line) {
    let quote = null;
    let previous = '';
    for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (quote !== null) {
            if (quote === '"' && c === '\\') {
                i++;
            } else if (c === quote) {
                quote = null;
                previous = c;
            }
            continue;
        }
        if (c === '#' && (i === 0 || line[i - 1] === ' ' || line[i - 1] === '\t')) {
            return line.slice(0, i);
        }
        if ((c === '"' || c === "'") && (previous === '' || QUOTE_LEAD.includes(previous))) {
            quote = c;
        } else if (c !== ' ' && c !== '\t') {
            previous = c;
        }
    }
    return line;
}

function unquote(s) {
    if (s.length >= 2 && s[0] === '"' && s.endsWith('"')) {
        return s.slice(1, -1).replace(/\\(.)/g, (whole, c) => (c === 'n' ? '\n' : c === 't' ? '\t' : c));
    }
    if (s.length >= 2 && s[0] === "'" && s.endsWith("'")) {
        return s.slice(1, -1).replace(/''/g, "'");
    }
    return s;
}

function scalar(s) {
    const text = s.trim();
    return text === '' || text === '~' || text === 'null' ? null : unquote(text);
}

function skipSpaces(s, at) {
    let i = at;
    while (i < s.length && (s[i] === ' ' || s[i] === '\t')) {
        i++;
    }
    return i;
}

/** Reads one scalar of a flow collection up to a stop character; returns the value and the index behind it. */
function flowScalar(s, start, stops) {
    let at = start;
    if (s[at] === '"' || s[at] === "'") {
        const quote = s[at];
        at++;
        while (at < s.length && s[at] !== quote) {
            at += quote === '"' && s[at] === '\\' ? 2 : 1;
        }
        at = Math.min(s.length, at + 1);
        return [unquote(s.slice(start, at)), at];
    }
    while (at < s.length && !stops.includes(s[at])) {
        at++;
    }
    return [scalar(s.slice(start, at)), at];
}

/** Reads one flow value; returns the value and the index behind it. Every loop round consumes at least one character. */
function flow(s, start, depth) {
    let at = skipSpaces(s, start);
    const opener = depth > MAX_DEPTH ? '' : s[at];
    if (opener === '[') {
        const items = [];
        at++;
        for (;;) {
            at = skipSpaces(s, at);
            if (at >= s.length) {
                return [items, at];
            }
            if (s[at] === ']') {
                return [items, at + 1];
            }
            if (s[at] === ',') {
                at++;
                continue;
            }
            const before = at;
            let value;
            [value, at] = flow(s, at, depth + 1);
            items.push(value);
            if (at === before) {
                at++;
            }
        }
    }
    if (opener === '{') {
        const map = new Map();
        at++;
        for (;;) {
            at = skipSpaces(s, at);
            if (at >= s.length) {
                return [map, at];
            }
            if (s[at] === '}') {
                return [map, at + 1];
            }
            if (s[at] === ',') {
                at++;
                continue;
            }
            const before = at;
            let name;
            [name, at] = flowScalar(s, at, ':,}');
            let value = null;
            if (s[at] === ':') {
                [value, at] = flow(s, at + 1, depth + 1);
            }
            if (name !== null) {
                map.set(name, value);
            }
            if (at === before) {
                at++;
            }
        }
    }
    return flowScalar(s, at, ',]}');
}

function inline(text) {
    return text[0] === '[' || text[0] === '{' ? flow(text, 0, 0)[0] : scalar(text);
}

function isItem(content) {
    return content === '-' || content.startsWith('- ');
}

/** Reads the block that starts at a line and is indented by a given width; returns the value and the index of the first line behind it. */
function block(lines, start, indent, depth) {
    let i = start;
    if (depth > MAX_DEPTH) {
        while (i < lines.length && lines[i].indent >= indent) {
            i++;
        }
        return [null, i];
    }
    if (isItem(lines[i].content)) {
        const items = [];
        while (i < lines.length && lines[i].indent >= indent) {
            if (lines[i].indent > indent) {
                i++;
                continue;
            }
            if (!isItem(lines[i].content)) {
                break;
            }
            const rest = lines[i].content.slice(1).trim();
            let value = null;
            if (rest === '') {
                i++;
                if (i < lines.length && lines[i].indent > indent) {
                    [value, i] = block(lines, i, lines[i].indent, depth + 1);
                }
            } else if (KEY.test(rest) && !'[{"\''.includes(rest[0])) {
                // A mapping opens on the line of the dash; its first entry is read as a line of its own, indented to where it stands.
                const inner = indent + lines[i].content.length - rest.length;
                lines[i] = { indent: inner, content: rest };
                [value, i] = block(lines, i, inner, depth + 1);
            } else {
                value = inline(rest);
                i++;
            }
            items.push(value);
        }
        return [items, i];
    }
    const map = new Map();
    while (i < lines.length && lines[i].indent >= indent) {
        const entry = lines[i].indent === indent ? KEY.exec(lines[i].content) : null;
        i++;
        if (entry === null) {
            continue;
        }
        const rest = (entry[2] ?? '').trim();
        let value = null;
        if (rest === '') {
            // A sequence may stand at the indentation of the key that holds it.
            if (i < lines.length && (lines[i].indent > indent || (lines[i].indent === indent && isItem(lines[i].content)))) {
                [value, i] = block(lines, i, lines[i].indent, depth + 1);
            }
        } else if (rest[0] === '|' || rest[0] === '>') {
            const parts = [];
            while (i < lines.length && lines[i].indent > indent) {
                parts.push(lines[i++].content);
            }
            value = parts.join('\n');
        } else {
            value = inline(rest);
        }
        map.set(unquote(entry[1]), value);
    }
    return [map, i];
}

/**
 * Reads a document.
 *
 * @param {string} text the content of the file
 * @returns {Map<string, *>|Array<*>} the top-level mapping or sequence; an empty mapping for a document without content
 */
function parse(text) {
    const lines = [];
    for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
        const line = stripComment(raw).trimEnd();
        const content = line.trim();
        if (content !== '' && content !== '---') {
            lines.push({ indent: line.length - line.trimStart().length, content });
        }
    }
    return lines.length === 0 ? new Map() : block(lines, 0, lines[0].indent, 0)[0];
}

module.exports = { parse };