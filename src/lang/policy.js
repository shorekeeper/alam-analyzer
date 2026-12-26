'use strict';

/**
 * The enforcement policy of a deployment as sanction descriptors are verified against it: the grants of the system actor and the relationship matrix of the annotations, both read from the plugin configuration.
 *
 * The grants come from 'alam.system': every node when 'allow-all' is set, the listed permissions otherwise; a configuration without that section grants nothing. Arming comes from 'alam': every automaton when 'armed' is set, the names listed under 'armed-automata' otherwise; a decision recorded at run time is not part of the configuration and is not known here. The matrix comes from 'annotations': 'implies' and 'requires' map a name to a list of names, 'conflicts' lists unordered pairs. Names outside the catalogue are ignored, as the plugin ignores them.
 *
 * The module does not depend on the editor API.
 */

const { ORDER, known } = require('./annotations');

const TRUE = /^(?:true|yes|on)$/i;

function texts(value) {
    return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];
}

/** Reads one directed relation of the matrix: a map from a name to the set of names it points at. */
function relation(section, name) {
    const out = new Map();
    const source = section instanceof Map ? section.get(name) : null;
    if (!(source instanceof Map)) {
        return out;
    }
    for (const [from, targets] of source) {
        if (known(from)) {
            out.set(from, new Set(texts(targets).filter(known)));
        }
    }
    return out;
}

/**
 * Reads the policy from a parsed configuration.
 *
 * @param {*} config the configuration as {@link module:lang/yaml} reads it
 * @returns {{grants: function(string): boolean, armed: function(string): boolean, closure: function(Set<string>): Set<string>, firstConflict: function(Set<string>): (Array<string>|null), firstMissing: function(Set<string>): (Array<string>|null)}} the permission predicate of the system actor, whether the configuration arms an automaton of a name, the expansion of an annotation set by implication, the first conflicting pair of a set, and the first unmet requirement of a set as the requiring and the required name; pairs are found in catalogue order
 */
function read(config) {
    const root = config instanceof Map ? config : new Map();
    const section = root.get('annotations');
    const implies = relation(section, 'implies');
    const requires = relation(section, 'requires');
    const conflicts = new Map();
    for (const pair of section instanceof Map && Array.isArray(section.get('conflicts')) ? section.get('conflicts') : []) {
        if (!Array.isArray(pair) || pair.length !== 2 || !known(pair[0]) || !known(pair[1]) || pair[0] === pair[1]) {
            continue;
        }
        for (const [a, b] of [pair, [pair[1], pair[0]]]) {
            conflicts.set(a, (conflicts.get(a) ?? new Set()).add(b));
        }
    }

    const alam = root.get('alam');
    const system = alam instanceof Map && alam.get('system') instanceof Map ? alam.get('system') : new Map();
    const allowAll = typeof system.get('allow-all') === 'string' && TRUE.test(system.get('allow-all'));
    const permissions = new Set(texts(system.get('permissions')));
    const armedGlobally = alam instanceof Map && typeof alam.get('armed') === 'string' && TRUE.test(alam.get('armed'));
    const armedAutomata = new Set(alam instanceof Map ? texts(alam.get('armed-automata')) : []);

    const firstPair = (set, table, present) => {
        for (const name of ORDER) {
            const targets = set.has(name) ? table.get(name) : undefined;
            if (targets === undefined) {
                continue;
            }
            for (const other of ORDER) {
                if (targets.has(other) && set.has(other) === present) {
                    return [name, other];
                }
            }
        }
        return null;
    };

    return Object.freeze({
        grants: (node) => allowAll || permissions.has(node),
        armed: (automaton) => armedGlobally || armedAutomata.has(automaton),
        closure: (names) => {
            const out = new Set(names);
            const work = [...names];
            while (work.length > 0) {
                for (const implied of implies.get(work.pop()) ?? []) {
                    if (!out.has(implied)) {
                        out.add(implied);
                        work.push(implied);
                    }
                }
            }
            return out;
        },
        firstConflict: (set) => firstPair(set, conflicts, true),
        firstMissing: (set) => firstPair(set, requires, false),
    });
}

module.exports = { read };