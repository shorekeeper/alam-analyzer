'use strict';

/**
 * The order in which the rules of a definitions directory are offered an event, and what an exclusive rule keeps from being offered it.
 *
 * The candidates are assembled the way the plugin arms rules: the units are the sources at the top of the definitions directory, in order of file name; within a unit the automata stand in declaration order and the rules of an automaton in member order. A rule is a candidate under each event it declares, once. The candidates of an event are ordered by descending priority of their automaton, those of one priority keeping the order they were assembled in. An exclusive rule that holds keeps every candidate ordered after it from being offered the event. A rule over several events is a sequence and holds only on the event that completes it, the last one it declares; under its other events it keeps nothing from anyone.
 *
 * Membership is read from the syntax tree, as {@link module:lang/lenses} reads it, so a unit with faults still takes part; the server arms no rule of a unit it rejects. Whether an automaton is armed for live effect is a matter of configuration and is not considered: an automaton that is not armed is a candidate all the same.
 *
 * The module does not depend on the editor API.
 */

const { membership } = require('./lenses');

function keyOf(file, name) {
    return file + '\n' + name;
}

/**
 * Assembles the candidates of every event.
 *
 * @param {Array<{file: string, origin: string, analysis: object}>} units the units of a definitions directory, as {@link module:lang/crossref} analyses them
 * @returns {Map<string, Array<object>>} the candidates by event name, in the order they are offered the event. A candidate carries 'file' and 'origin' of the unit of its automaton, 'automaton', 'priority', 'rule', 'exclusive', 'ruleFile' (the file that declares the rule), 'at' (the span of the declared rule name in that file), and 'claims' (the event on which the rule can hold).
 */
function order(units) {
    // A rule is declared by its own unit or by a source that unit imports; the declaration holds what the importing unit does not see.
    const declared = new Map();
    for (const unit of units) {
        for (const d of unit.analysis.declarations) {
            if (d.kind === 'Rule' && !declared.has(keyOf(unit.file, d.name))) {
                declared.set(keyOf(unit.file, d.name), { unit, node: d });
            }
        }
    }
    const planned = units.filter((unit) => !unit.origin.includes('/'))
        .sort((a, b) => (a.origin < b.origin ? -1 : a.origin > b.origin ? 1 : 0));
    const byEvent = new Map();
    for (const unit of planned) {
        const { declarations, resolution } = unit.analysis;
        const members = membership(unit.analysis);
        for (const d of declarations) {
            if (d.kind !== 'Automaton') {
                continue;
            }
            // An automaton whose header failed defines nothing.
            const own = resolution.symbolAt(d.nameAt);
            if (own === null || own.kind !== 'automaton' || own.node !== d) {
                continue;
            }
            for (const name of members.get(d) ?? []) {
                const symbol = resolution.globals.find((g) => g.kind === 'rule' && g.name === name);
                if (symbol === undefined || !Array.isArray(symbol.events) || symbol.events.length === 0) {
                    continue;
                }
                const home = declared.get(keyOf(symbol.origin ? symbol.origin.file : unit.file, name));
                if (home === undefined) {
                    continue;
                }
                const candidate = {
                    file: unit.file, origin: unit.origin, automaton: d.name, priority: d.priority, rule: name, exclusive: home.node.exclusive,
                    ruleFile: home.unit.file, at: home.unit.analysis.tokens.span(home.node.nameAt),
                    // A rule over several events is a sequence, which holds only on the event that completes it: the last one it declares.
                    claims: symbol.events[symbol.events.length - 1].name,
                };
                for (const event of new Set(symbol.events.map((e) => e.name))) {
                    if (!byEvent.has(event)) {
                        byEvent.set(event, []);
                    }
                    byEvent.get(event).push(candidate);
                }
            }
        }
    }
    for (const list of byEvent.values()) {
        // The sort is stable, so candidates of one priority keep the order they were assembled in.
        list.sort((a, b) => b.priority - a.priority);
    }
    return byEvent;
}

/**
 * Returns where an automaton stands among the candidates of each event it observes.
 *
 * @param {Map<string, Array<object>>} byEvent the candidates, as {@link order} assembles them
 * @param {string} file the file of the unit that declares the automaton
 * @param {string} automaton the automaton name
 * @returns {Array<{event: string, position: number, total: number}>} per event, the one-based place of the first candidate of the automaton and the number of candidates
 */
function standing(byEvent, file, automaton) {
    const out = [];
    for (const [event, list] of byEvent) {
        const index = list.findIndex((candidate) => candidate.file === file && candidate.automaton === automaton);
        if (index >= 0) {
            out.push({ event, position: index + 1, total: list.length });
        }
    }
    return out;
}

/**
 * Returns what a rule keeps from being offered an event, wherever it is a candidate.
 *
 * @param {Map<string, Array<object>>} byEvent the candidates, as {@link order} assembles them
 * @param {string} ruleFile the file that declares the rule
 * @param {string} rule the rule name
 * @returns {Array<{automaton: string, origin: string, event: string, holds: boolean, after: Array<object>}>} one entry per automaton and event the rule is a candidate under, with whether the rule can hold on that event, and the candidates ordered after it when the rule is exclusive and can hold, none otherwise
 */
function suppressed(byEvent, ruleFile, rule) {
    const out = [];
    for (const [event, list] of byEvent) {
        list.forEach((candidate, i) => {
            if (candidate.ruleFile === ruleFile && candidate.rule === rule) {
                out.push({ automaton: candidate.automaton, origin: candidate.origin, event, holds: candidate.claims === event, after: candidate.exclusive && candidate.claims === event ? list.slice(i + 1) : [] });
            }
        });
    }
    return out;
}

/**
 * Lists the exclusivity marks of the rules of a unit.
 *
 * @param {object} analysis an analysis result
 * @returns {Array<{name: string, span: object}>} the rule name and the span of the word that marks the rule as exclusive, in source order
 */
function exclusives(analysis) {
    const { tokens, declarations } = analysis;
    return declarations.filter((d) => d.kind === 'Rule' && d.exclusive).map((d) => ({ name: d.name, span: tokens.span(d.nameAt + 1) }));
}

/**
 * Finds the exclusivity mark at a position.
 *
 * @param {object} analysis an analysis result
 * @param {number} line one-based line
 * @param {number} column one-based column
 * @returns {{name: string, span: object}|null} the mark, or null when the position holds none
 */
function exclusiveAt(analysis, line, column) {
    return exclusives(analysis).find((mark) => mark.span.line === line && mark.span.column <= column && column < mark.span.endColumn) ?? null;
}

module.exports = { order, standing, suppressed, exclusives, exclusiveAt };