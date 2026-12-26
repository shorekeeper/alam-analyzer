'use strict';

/**
 * Closed vocabulary of the ALAM definition language, mirrored from the compiler: the lexer keyword table, the intrinsic set, the built-in function set, the event catalogue, and the built-in type and sum names.
 *
 * The tables are the single source every editor feature reads names from; the TextMate grammar repeats them as alternations and the test suite holds the two in agreement. Every export is frozen.
 */

/** Reserved words, exactly the set the compiler lexer classifies as keywords. */
const KEYWORDS = Object.freeze([
    'rule', 'condition', 'trigger', 'guard', 'verdict', 'template', 'where', 'automaton', 'override', 'use', 'const', 'schema',
    'matrix', 'row', 'transform', 'expand', 'match', 'with', 'true', 'false', 'select', 'otherwise', 'import',
]);

/** Words reserved in one syntactic position only: 'exclusive' between a rule name and its body, 'priority' in automaton item position. Elsewhere they are identifiers. */
const CONTEXTUAL_WORDS = Object.freeze(['exclusive', 'priority']);

/** Pure intrinsic functions, applied by name and typed per call site. */
const INTRINSICS = Object.freeze([
    'concat', 'lower', 'upper', 'trim', 'contains', 'starts_with', 'ends_with', 'replace', 'substring', 'length', 'text',
    'to_real', 'round', 'floor', 'ceil', 'min', 'max', 'abs', 'any', 'all', 'filter', 'map',
]);

/** Environment-reading built-in functions of effect QUERY. */
const BUILTIN_FUNCTIONS = Object.freeze(['precedent', 'fingerprint_score', 'is_online', 'is_staff', 'now']);

/** Concrete event types of the event catalogue. */
const EVENTS = Object.freeze(['Chat', 'Break', 'Login', 'Evasion', 'Command', 'Place', 'Death', 'Kill', 'Quit', 'Sign', 'Anvil', 'Book']);

/** Name of the base event type every concrete event is assignable to. */
const BASE_EVENT = 'Event';

/** Names of the type namespace. */
const TYPE_NAMES = Object.freeze(['Bool', 'Int', 'Real', 'Text', 'Duration', 'Rule', 'Account', 'Measure', 'Sanction', 'Layout']);

/** Value-namespace path roots of the built-in sums. */
const SUM_ROOTS = Object.freeze(['Measure', 'Duration', 'Escalation', 'Annotation', 'Attribution', 'DryRun', 'GroupBy', 'Trigger']);

/** Heads admitted only as construction targets with event arguments. */
const CONSTRUCTION_HEADS = Object.freeze(['Step', 'Rule']);

module.exports = {
    KEYWORDS,
    CONTEXTUAL_WORDS,
    INTRINSICS,
    BUILTIN_FUNCTIONS,
    EVENTS,
    BASE_EVENT,
    TYPE_NAMES,
    SUM_ROOTS,
    CONSTRUCTION_HEADS,
};