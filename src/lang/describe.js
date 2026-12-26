'use strict';

/**
 * Rendering of symbols for a reader: a signature in the notation of the language, and the comment lines that stand directly above a declaration.
 *
 * Signatures of declared symbols quote the source; signatures of built-in symbols are rendered from the built-in world; a symbol of an imported declaration carries the signature rendered in its own source. A local name carries the type the type checker gave it, where it gave one, and a field carries its owner and type. The output is source text and technical notation only.
 *
 * The module does not depend on the editor API.
 */

const builtins = require('./builtins');
const T = require('./types');

const VALUE_LIMIT = 80;

/** Signatures of the heads admitted only as construction targets. */
const HEADS = Object.freeze({
    Step: 'Step<E> { guard: (E) -> Bool }',
    Rule: 'Rule<E1, ..., En> { trigger: Trigger, guard: (E1, ..., En) -> Bool, verdict: (E1, ..., En) -> Sanction }',
});

function flat(text) {
    return text.replace(/\s+/g, ' ').trim();
}

function sourceOf(tokens, node) {
    return flat(tokens.text(node.first, node.last));
}

function abbreviate(text) {
    return text.length <= VALUE_LIMIT ? text : text.slice(0, VALUE_LIMIT - 3) + '...';
}

function fieldTexts(fields) {
    return fields.map((f) => f.name + ': ' + T.show(f.type));
}

function ctorText(ctor) {
    return ctor.fields.length === 0 ? ctor.name : ctor.name + '(' + fieldTexts(ctor.fields).join(', ') + ')';
}

function block(head, lines) {
    return lines.length === 0 ? head + ' { }' : head + ' {\n' + lines.map((line) => '    ' + line).join('\n') + '\n}';
}

/**
 * Renders the signature of a symbol.
 *
 * @param {import('./tokens').TokenBuffer} tokens the token buffer the symbol was resolved over
 * @param {object} symbol a symbol of a resolution
 * @returns {string} the signature, possibly over several lines
 */
function signature(tokens, symbol) {
    if (typeof symbol.signatureText === 'string') {
        return symbol.signatureText;
    }
    const node = symbol.node;
    const subject = symbol.subject;
    switch (symbol.kind) {
        case 'constant':
            return 'const ' + sourceOf(tokens, node.type) + ' ' + symbol.name;
        case 'schema':
            return block('schema ' + symbol.name, node.fields.map((f) => sourceOf(tokens, f.type) + ' ' + f.name + ';'));
        case 'matrix':
            return 'matrix<' + sourceOf(tokens, node.schema) + '> ' + symbol.name + '  // ' + node.rows.length + ' row(s)';
        case 'transform':
            return 'transform<' + sourceOf(tokens, node.from) + ' -> ' + sourceOf(tokens, node.to) + '> ' + symbol.name;
        case 'template': {
            const kind = node.templateKind.toLowerCase();
            const lines = ['template<' + node.params.map((p) => sourceOf(tokens, p)).join(', ') + '>'];
            if (node.constraints.length > 0) {
                lines.push('where { ' + node.constraints.map((c) => sourceOf(tokens, c) + ';').join(' ') + ' }');
            }
            lines.push(kind + ' ' + symbol.name);
            for (const spec of symbol.specs) {
                lines.push('template<> ' + kind + ' ' + symbol.name + '<'
                    + flat(tokens.text(spec.args[0].first, spec.args[spec.args.length - 1].last)) + '>');
            }
            return lines.join('\n');
        }
        case 'rule':
            return 'rule<' + node.events.join(', ') + '> ' + symbol.name + (node.exclusive ? ' exclusive' : '');
        case 'automaton':
            return 'automaton ' + symbol.name + (node.parent === null ? '' : ' : ' + node.parent)
                + (node.priorityItem === null ? '' : '  // priority ' + node.priority);
        case 'template-parameter':
            return sourceOf(tokens, node) + '  // parameter of template ' + symbol.owner;
        case 'parameter':
            return symbol.name + (symbol.type ? ': ' + T.show(symbol.type) : '') + '  // lambda parameter';
        case 'binding':
            return symbol.name + (symbol.type ? ': ' + T.show(symbol.type) : '') + ' = ' + abbreviate(sourceOf(tokens, node.value));
        case 'field':
            return symbol.owner + '.' + symbol.name + ': ' + T.show(symbol.type);
        case 'intrinsic':
            return builtins.intrinsic(symbol.name).join('\n');
        case 'function':
            return symbol.name + '(' + subject.params.map(T.show).join(', ') + ') -> ' + T.show(subject.result) + '  // effect ' + subject.effect;
        case 'event':
            return symbol.name + ' { ' + fieldTexts(subject.fields).join(', ') + ' }';
        case 'sum':
            return symbol.name + '\n    = ' + subject.ctors.map(ctorText).join('\n    | ');
        case 'constructor':
            return subject.sum.name + '::' + ctorText(subject.ctor);
        case 'record':
            return block(symbol.name, fieldTexts(subject.fields).map((line) => line + ','));
        case 'guard':
            return symbol.name + ': ' + T.show(subject);
        case 'type':
            return typeof subject === 'string' ? HEADS[subject] : subject.name;
        default:
            return symbol.name;
    }
}

/**
 * Returns the comment that documents a declaration: the run of lines holding nothing but a line comment that ends on the line directly above the declaration.
 *
 * @param {import('./tokens').TokenBuffer} tokens the token buffer
 * @param {object} node a declaration node
 * @returns {string|null} the comment text without its markers, one line per comment line, or null when the declaration has none
 */
function documentation(tokens, node) {
    const from = node.first === 0 ? 0 : tokens.end(node.first - 1);
    const lines = tokens.source.slice(from, tokens.start(node.first)).split('\n');
    // The last piece is what precedes the declaration on its own line; anything but whitespace there is a block comment, which documents nothing.
    if (lines[lines.length - 1].trim() !== '') {
        return null;
    }
    // The first piece shares its line with the preceding token and is a trailing comment of that token, unless the unit starts here.
    const stop = from === 0 ? 0 : 1;
    const out = [];
    for (let i = lines.length - 2; i >= stop; i--) {
        const line = lines[i].trim();
        if (!line.startsWith('//')) {
            break;
        }
        out.push(line.slice(2).replace(/^ /, ''));
    }
    return out.length === 0 ? null : out.reverse().join('\n');
}

module.exports = { signature, documentation };