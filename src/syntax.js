'use strict';

/**
 * Editor features driven by the syntax of a document: outline, folding, selection ranges, and the grammar hover.
 *
 * Each provider is a thin adapter: the analysis comes from {@link module:documents}, the feature data from the modules under 'lang', and this module converts coordinates and attaches the localised labels.
 */

const vscode = require('vscode');
const documents = require('./documents');
const { folds } = require('./lang/folds');
const grammar = require('./lang/grammar');
const { inspect } = require('./lang/inspect');
const { tokenAt, pathAt, spanOf } = require('./lang/locate');
const { outcomes } = require('./lang/outcomes');
const { outline } = require('./lang/outline');
const { surface } = require('./lang/surface');

const LANGUAGE_ID = 'alam';

/** Editor symbol kind of each outline entry kind. The editor offers no kinds of its own for rules and automata; the nearest icons are used. */
const SYMBOL_KINDS = Object.freeze({
    import: vscode.SymbolKind.Module,
    constant: vscode.SymbolKind.Constant,
    schema: vscode.SymbolKind.Struct,
    field: vscode.SymbolKind.Field,
    matrix: vscode.SymbolKind.Array,
    function: vscode.SymbolKind.Function,
    expansion: vscode.SymbolKind.Operator,
    template: vscode.SymbolKind.Interface,
    rule: vscode.SymbolKind.Event,
    clause: vscode.SymbolKind.Property,
    automaton: vscode.SymbolKind.Package,
    use: vscode.SymbolKind.Key,
    override: vscode.SymbolKind.Key,
});

/** Converts a one-based span to the zero-based range of the editor. */
function toRange(at) {
    return new vscode.Range(at.line - 1, at.column - 1, at.endLine - 1, at.endColumn - 1);
}

function formatSpan(at) {
    return at.line + ':' + at.column + '-' + at.endLine + ':' + at.endColumn;
}

function toSymbol(tokens, entry) {
    const symbol = new vscode.DocumentSymbol(entry.name, entry.detail, SYMBOL_KINDS[entry.kind],
        toRange(spanOf(tokens, entry.first, entry.last)), toRange(tokens.span(entry.nameAt)));
    symbol.children = entry.children.map((child) => toSymbol(tokens, child));
    return symbol;
}

function provideDocumentSymbols(document) {
    const { tokens, declarations } = documents.analysisOf(document);
    return outline(tokens, declarations).map((entry) => toSymbol(tokens, entry));
}

function provideFoldingRanges(document) {
    return folds(documents.analysisOf(document).tokens).map((fold) => new vscode.FoldingRange(
        fold.startLine - 1, fold.endLine - 1, fold.kind === 'comment' ? vscode.FoldingRangeKind.Comment : vscode.FoldingRangeKind.Region));
}

function provideSelectionRanges(document, positions) {
    const { tokens, declarations } = documents.analysisOf(document);
    return positions.map((position) => {
        const index = tokenAt(tokens, position.line + 1, position.character + 1, true);
        if (index < 0) {
            return new vscode.SelectionRange(new vscode.Range(position, position));
        }
        // The chain runs from the unit inwards; each range is linked to the one around it, and a node that covers exactly what its parent covers adds no step.
        let current;
        const link = (range) => {
            if (current === undefined || !current.range.isEqual(range)) {
                current = new vscode.SelectionRange(range, current);
            }
        };
        for (const step of pathAt(declarations, index)) {
            link(toRange(spanOf(tokens, step.node.first, step.node.last)));
        }
        link(toRange(tokens.span(index)));
        return current;
    });
}

function stepText(step) {
    const role = step.role === 'decl' ? '' : step.role + ': ';
    return '`' + role + step.production + (step.name === '' ? '' : ' ' + step.name) + '`';
}

/** Escapes the characters Markdown gives a meaning to, so source text is shown as written. */
function escapeMarkdown(text) {
    return text.replace(/[\\`*_{}[\]()#+\-.!|<>~&=]/g, '\\$&');
}

/** Appends the description of the symbol under the pointer: its signature, its kind with definition and reference count, and the comment that documents its declaration. */
function appendSymbol(markdown, symbol) {
    if (symbol === null) {
        return;
    }
    markdown.appendCodeblock(symbol.signature, LANGUAGE_ID);
    const facts = ['**' + vscode.l10n.t('Symbol') + '** `' + symbol.kind + '`'];
    if (symbol.definition !== null) {
        facts.push('**' + vscode.l10n.t('Definition') + '** ' + (symbol.file === null ? '' : escapeMarkdown(symbol.file) + ' ')
            + symbol.definition.line + ':' + symbol.definition.column);
    }
    facts.push('**' + vscode.l10n.t('References') + '** ' + symbol.references);
    markdown.appendMarkdown(facts.join(', '));
    if (symbol.documentation !== null) {
        markdown.appendMarkdown('\n\n' + symbol.documentation.split('\n').map(escapeMarkdown).join('  \n'));
    }
    markdown.appendMarkdown('\n\n---\n\n');
}

/** Renders the alternatives of one field of an outcome; source values are escaped, since they quote text literals. */
function outcomeCell(fact) {
    const known = fact.alternatives.map(escapeMarkdown);
    if (fact.dynamic) {
        known.push('*' + vscode.l10n.t('depends on the event') + '*');
    }
    return known.join(' / ');
}

/** Appends the table of what the verdict of a rule can ask for, one row per sanction descriptor. */
function appendOutcomes(markdown, rows) {
    if (rows === null || rows.length === 0) {
        return;
    }
    const head = [vscode.l10n.t('Line'), vscode.l10n.t('Layout'), vscode.l10n.t('Measure'), vscode.l10n.t('Duration'), vscode.l10n.t('Annotations')];
    const lines = ['| ' + head.join(' | ') + ' |', '|---:|---|---|---|---|'];
    for (const row of rows) {
        lines.push('| ' + [String(row.span.line), outcomeCell(row.layout), outcomeCell(row.measure), outcomeCell(row.duration),
            outcomeCell(row.annotations)].join(' | ') + ' |');
    }
    markdown.appendMarkdown(lines.join('\n') + '\n\n---\n\n');
}

/** Appends the command surface a sanction descriptor materialises to. The text quotes source values, so it is set in a code block. */
function appendSurface(markdown, found) {
    if (found === null) {
        return;
    }
    markdown.appendMarkdown('**' + vscode.l10n.t('Issued as') + '**\n');
    markdown.appendCodeblock(found.text, 'text');
    markdown.appendMarkdown('\n---\n\n');
}

function provideHover(document, position) {
    const info = inspect(documents.analysisOf(document), position.line + 1, position.character + 1);
    if (info === null) {
        return undefined;
    }
    const markdown = new vscode.MarkdownString();
    appendSymbol(markdown, info.symbol);
    appendOutcomes(markdown, outcomes(documents.analysisOf(document), position.line + 1, position.character + 1));
    appendSurface(markdown, surface(documents.analysisOf(document), position.line + 1, position.character + 1));
    if (info.productions.length > 0) {
        markdown.appendCodeblock(info.productions.map(grammar.render).join('\n'), 'ebnf');
    }
    // Everything placed between backticks is a class name, a production name, an identifier, or a number; none of them can hold a backtick.
    const lines = ['**' + vscode.l10n.t('Token') + '** `' + info.token.kind + '` ' + formatSpan(info.token.span)];
    if (info.rule !== null) {
        lines.push('**' + vscode.l10n.t('Rule') + '** ' + escapeMarkdown(info.rule.text)
            + (info.rule.limitation === null ? '' : ', **' + vscode.l10n.t('Limitation') + '** ' + escapeMarkdown(info.rule.limitation)));
    }
    if (info.verified !== null) {
        // The alternatives quote source values, text literals included, so they are escaped and not set in a code span.
        const known = info.verified.alternatives.map(escapeMarkdown);
        if (info.verified.dynamic) {
            known.push('*' + vscode.l10n.t('depends on the event') + '*');
        }
        lines.push('**' + vscode.l10n.t('Static value') + '** ' + known.join(' / '));
    }
    if (info.type !== null) {
        lines.push('**' + vscode.l10n.t('Type') + '** `' + info.type + '`');
    }
    if (info.value !== null) {
        lines.push('**' + vscode.l10n.t('Value') + '** `' + info.value + '`');
    }
    if (info.node !== null) {
        lines.push('**' + vscode.l10n.t('Node') + '** `' + info.node.production + '` ' + formatSpan(info.node.span) + ', '
            + vscode.l10n.t('{0} tokens', info.node.tokens));
        lines.push('**' + vscode.l10n.t('Path') + '** ' + info.path.map(stepText).join(' > '));
    }
    markdown.appendMarkdown(lines.join('  \n'));
    return new vscode.Hover(markdown, toRange(info.token.span));
}

/**
 * Registers the syntax-driven features for ALAM documents.
 *
 * @param {vscode.ExtensionContext} context the extension context, which owns the registrations
 * @returns {void}
 */
function register(context) {
    const selector = { language: LANGUAGE_ID };
    context.subscriptions.push(
        vscode.languages.registerDocumentSymbolProvider(selector, { provideDocumentSymbols }),
        vscode.languages.registerFoldingRangeProvider(selector, { provideFoldingRanges }),
        vscode.languages.registerSelectionRangeProvider(selector, { provideSelectionRanges }),
        vscode.languages.registerHoverProvider(selector, { provideHover }));
}

module.exports = { register };