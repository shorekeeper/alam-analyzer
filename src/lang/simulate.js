'use strict';

/**
 * The simulation command that offers a rule its event.
 *
 * The command has the form the plugin takes: the event kind, the subject, and one text the plugin turns into the fields of the event. A simulation admits only the event that completes a trigger, so the kind is the last event a rule declares. The text fills one field per kind, the primary one: the message of a chat line, the block of a break or a placement, the address of a login, the score of an evasion, the root of a command followed by its arguments, the cause of a death, the victim of a kill, the text of a sign, the name of an anvil, and the title of a book; a quit takes none.
 *
 * Where the guard of the rule is a lambda that holds, by conjunction, the primary field equal to a literal or a constant, or the score at or above one, that value is put in; elsewhere a placeholder names the field. The derivation reads the guard of the rule only: step guards, disjunctions, and conditions over other fields are not considered, so the command is a starting point and not a proof that the rule fires.
 *
 * The module does not depend on the editor API.
 */

/** The field of each event the text of a simulation fills. */
const PRIMARY = Object.freeze({
    Chat: 'message', Break: 'block', Login: 'ip', Evasion: 'score', Command: 'command', Place: 'block', Death: 'cause', Kill: 'victim',
    Sign: 'text', Anvil: 'name', Book: 'title',
});

/** Collects what a guard body holds its event fields to: equalities with a text, and lower bounds of a number. */
function constraints(analysis, body, param) {
    const { resolution, evaluation } = analysis;
    const fieldOf = (n) => (n.kind === 'Member' && n.receiver.kind === 'NameRef' && n.receiver.name === param ? n.name : null);
    const literal = (n, numeric) => {
        let v = null;
        if (n.kind === 'TextLit' || n.kind === 'RealLit' || n.kind === 'IntLit') {
            v = n.value;
        } else if (n.kind === 'NameRef' && evaluation !== null) {
            const symbol = resolution.symbolAt(n.at);
            const held = symbol !== null && symbol.kind === 'constant' ? evaluation.constants.get(n.name) : undefined;
            v = held !== undefined && (held.tag === 'text' || held.tag === 'real' || held.tag === 'int') ? held.value : null;
        }
        if (v === null || (typeof v === 'string') === numeric) {
            return null;
        }
        return String(v);
    };
    const found = new Map();
    const work = [body];
    while (work.length > 0) {
        const e = work.pop();
        if (e.kind === 'Where') {
            work.push(e.body);
        } else if (e.kind === 'Binary' && e.op === 'AND') {
            work.push(e.right, e.left);
        } else if (e.kind === 'Binary' && (e.op === 'EQ' || e.op === 'GE')) {
            const numeric = e.op === 'GE';
            const pairs = numeric ? [[e.left, e.right]] : [[e.left, e.right], [e.right, e.left]];
            for (const [side, other] of pairs) {
                const field = fieldOf(side);
                const value = field === null ? null : literal(other, numeric);
                if (value !== null && !found.has(field)) {
                    found.set(field, value);
                }
            }
        }
    }
    return found;
}

/**
 * Builds the simulation command of a rule.
 *
 * @param {object} analysis an analysis result
 * @param {object} rule a rule declaration node
 * @returns {{command: string, derived: boolean}} the command with a placeholder for the subject, and whether its text was derived from the guard
 */
function simulation(analysis, rule) {
    const event = rule.events[rule.events.length - 1];
    const primary = PRIMARY[event];
    let data = null;
    if (primary !== undefined && rule.guard.kind === 'Lambda' && rule.guard.params.length === rule.events.length) {
        const found = constraints(analysis, rule.guard.body, rule.guard.params[rule.guard.params.length - 1]);
        const value = found.get(primary);
        // A text over several lines cannot be typed as one command.
        if (value !== undefined && !/[\r\n]/.test(value)) {
            data = event === 'Command' && found.has('args') && !/[\r\n]/.test(found.get('args')) ? value + ' ' + found.get('args') : value;
        }
    }
    const head = '/alam simulate ' + event.toLowerCase() + ' <player>';
    if (data !== null) {
        return { command: data === '' ? head : head + ' ' + data, derived: true };
    }
    // Without a text an evasion is simulated at the highest score, which is the common case; any other field is named.
    return { command: primary === undefined || event === 'Evasion' ? head : head + ' <' + primary + '>', derived: false };
}

module.exports = { simulation };