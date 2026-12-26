'use strict';

/**
 * Documentation of the diagnostic codes the analyzer reports: the phase that reports a code, what it means, and how it is resolved.
 *
 * The test suite holds the table complete: every code a module under 'lang' reports has an entry.
 *
 * The module does not depend on the editor API.
 */

/** Entries by code: the phase, the meaning, and the resolution. */
const TABLE = Object.freeze({
    L001: ['Lexing', 'A character starts no token of the language.', 'Remove the character; free text belongs inside a text literal or a comment.'],
    L002: ['Lexing', 'A text literal is not closed before the end of the source.', 'Close the literal with a double quote.'],
    L003: ['Lexing', 'A backslash in a text literal is followed by a character that forms no escape.', 'Use one of the escapes for a double quote, a backslash, n, t, or r; a literal backslash is written twice.'],
    L004: ['Lexing', 'A duration literal does not alternate digit runs and unit letters.', 'Write each number with one of the units s, m, h, d, w, as in 1d12h.'],
    L005: ['Lexing', 'An integer literal exceeds the signed 64-bit range.', 'Use a smaller value.'],
    L006: ['Lexing', 'A block comment is not closed before the end of the source.', 'Close the comment.'],
    L007: ['Lexing', 'A single ampersand is no operator.', 'Write the conjunction as two ampersands.'],
    L008: ['Lexing', 'A single vertical bar is no operator.', 'Write the disjunction as two vertical bars.'],

    P001: ['Parsing', 'A specific token was expected at this position; the message names it.', 'Supply the expected token. The declaration is abandoned up to the next declaration keyword.'],
    P002: ['Parsing', 'A declaration was expected at the top level.', 'Start the construct with a declaration keyword: import, const, schema, matrix, transform, expand, template, rule, automaton.'],
    P003: ['Parsing', 'An expression was expected.', 'Supply a value: a literal, a name, a construction, a lambda, a select, or a match.'],
    P004: ['Parsing', 'The wildcard stands where an expression is expected.', 'The wildcard is admitted only as a match pattern and as a specialisation argument.'],
    P006: ['Parsing', 'A path separator follows something other than a name.', 'A path consists of names joined by the separator, as in Measure::MUTE.'],
    P007: ['Parsing', 'An expansion does not apply a transform.', 'Write the expansion as the application of a transform to a matrix: expand name(rows);'],
    P008: ['Parsing', 'A match arm does not start with a pattern.', 'A pattern is an integer, an integer range, a constructor path, or the wildcard.'],
    P009: ['Parsing', 'The constraint block of a template is empty.', 'State at least one constraint or remove the block.'],
    P010: ['Parsing', 'A field is initialised twice in one construction.', 'Keep one initializer per field.'],
    P011: ['Parsing', 'A template parameter has a type and no name.', 'Name the parameter after its type.'],
    P014: ['Parsing', 'A select holds only its fallback.', 'Add a conditional branch, or write the fallback value by itself.'],
    P015: ['Parsing', 'A binding block entry does not start with a name.', 'Write each binding as name = expression.'],
    P016: ['Parsing', 'Two bindings of one block share a name.', 'Rename one of them.'],
    P017: ['Parsing', 'A binding block holds no binding.', 'Add a binding or remove the block.'],
    P018: ['Parsing', 'A branch follows the fallback of a select.', 'Move the fallback to the end.'],
    P019: ['Parsing', 'A select has no fallback.', 'Add an otherwise branch; a quick fix adds one that repeats the last branch.'],
    P020: ['Parsing', 'An import is not followed by a quoted path.', 'Write the path as a text literal relative to the definitions directory.'],
    P021: ['Parsing', 'The priority of an automaton is declared twice, is no integer, or exceeds one million in magnitude.', 'Declare one integer priority per automaton.'],

    I001: ['Imports', 'An import path names no readable source.', 'Correct the path; it is relative to the definitions directory.'],
    I002: ['Imports', 'A source imports itself through a chain of imports.', 'Break the cycle; shared declarations belong in a source both sides import.'],
    I003: ['Imports', 'An import path is absolute, leaves the definitions directory, or does not name an .alam source.', 'Use a relative path without . and .. segments.'],
    W005: ['Imports', 'An imported source declares an automaton, which an import does not arm.', 'Declare the automaton in a unit at the top of the definitions directory, or ignore the warning for a source that is also planned by itself.'],

    E001: ['Name resolution', 'A name, a path, a template, or a parent automaton is not known at this position.', 'Declare it before its use, or correct the spelling; names are visible from their declaration onward.'],
    E002: ['Name resolution', 'A type is not known, or is applied to arguments it does not take.', 'Use a built-in type, a schema declared above, or a sum name.'],
    E014: ['Name resolution', 'A name is defined twice in one namespace.', 'Rename one of the definitions; the related position shows the first.'],
    E022: ['Name resolution', 'An automaton item does not name a rule, or an override names a rule bound to another event.', 'Name a rule declared above; an override replaces rules of the event its rule declares first.'],
    E025: ['Name resolution', 'An event name is not in the event catalogue.', 'Use one of the catalogue events, such as Chat, Login, or Evasion.'],
    E028: ['Name resolution', 'A template parameter has a type templates do not admit.', 'Admissible types are Measure, Annotation, Escalation, the Duration term, Duration, Int, Text, Rule, and lists of these.'],

    E003: ['Type checking', 'An expression has another type than its position expects.', 'No conversion is implicit; convert explicitly or change the expression.'],
    E004: ['Type checking', 'A construction or an update names a field its type does not have.', 'Use a field of the type; completion lists them.'],
    E005: ['Type checking', 'A construction does not supply every field of its type.', 'Add the missing fields; a quick fix adds them where each has a value that is known to check.'],
    E006: ['Type checking', 'The target of a construction names nothing constructible.', 'Construct a record, a constructor with fields, Step<E>, or Rule<E, ...>.'],
    E007: ['Type checking', 'A function that reads the enforcement environment is called where only pure computation is admitted.', 'Queries are admitted in guards only; move the read into the guard.'],
    E008: ['Type checking', 'The number of arguments, parameters, or cells differs from what is declared.', 'Supply exactly the declared number.'],
    E009: ['Type checking', 'A lambda stands where no function type is expected.', 'A lambda takes its parameter types from its position; pass it where a function is expected.'],
    E010: ['Type checking', 'The subject of a match is neither Int nor a sum.', 'Match over an integer or a sum value; use select for other conditions.'],
    E011: ['Type checking', 'A match does not cover every value of its subject.', 'Add an unguarded wildcard arm, or cover every nullary constructor; quick fixes do either.'],
    E012: ['Type checking', 'A match arm can never be taken.', 'Remove the arm or move it before the arm that covers it.'],
    E013: ['Type checking', 'A pattern does not fit the type of the subject, or a range is inverted.', 'Use integer patterns over Int and nullary constructor paths over a sum.'],
    E015: ['Type checking', 'A member is read from a value that has no such member.', 'Read a field of the record or event; completion lists them.'],
    E016: ['Type checking', 'A composition names something that is no pure single-parameter function, or whose result does not feed the receiver.', 'Compose transforms whose types chain.'],
    E017: ['Type checking', 'A template is used without arguments, or a specialisation has another kind than its template.', 'Instantiate the template with its arguments between angle brackets.'],
    E018: ['Type checking', 'A specialisation supplies another number of arguments than its template declares.', 'Supply one argument per parameter; the wildcard stands for any value.'],
    E019: ['Type checking', 'An operator is not defined between the types of its operands.', 'Operands of arithmetic and ordering share one type; quick fixes convert between Int and Real.'],
    E023: ['Type checking', 'An expansion does not apply a pure single-parameter transform that yields Layout or Rule values.', 'Expand a transform from a row type to Layout or Rule over a matrix of that row type.'],
    E032: ['Type checking', 'Equality is not defined between the operands.', 'Compare values of one primitive or sum type; accounts, records, and lists have no equality.'],
    E033: ['Type checking', 'An empty list stands where no element type is expected.', 'Use the list where its type is known, such as a typed constant or a field.'],
    E035: ['Type checking', 'A constructor that takes arguments is used as a value.', 'Apply the constructor to its arguments.'],
    E036: ['Type checking', 'A name that denotes no value is used as one.', 'Intrinsics must be applied; schemas, rules, and automata are not values.'],
    E037: ['Type checking', 'A value that is no function is applied.', 'Apply a transform, a lambda, a template instance, or a function.'],
    E041: ['Type checking', 'An intrinsic is applied to an operand of a type it is not defined on.', 'See the signature of the intrinsic in its hover.'],
    E042: ['Type checking', 'A range specialisation is given for a parameter whose type is not ordered.', 'Ranges are admitted over Int, Real, and Duration.'],
    E043: ['Type checking', 'A literal text pattern is malformed.', 'Close every group and character class, and do not start an alternative with a repetition sign.'],

    V001: ['Evaluation', 'A trigger does not fit its rule: the event count, the recurrence count, or the span is out of range.', 'Atomic, cooled, and repeated triggers observe one event; counts lie in 1..10000; spans are positive.'],
    V002: ['Evaluation', 'The steps of a sequence do not agree with the events of its rule.', 'Give at least two steps, one per declared event, in declaration order.'],
    V003: ['Evaluation', 'An instantiation violates a constraint of its template.', 'Change the arguments so every constraint holds.'],
    V005: ['Evaluation', 'A compile-time division or remainder has a zero divisor.', 'Change the divisor.'],
    V006: ['Evaluation', 'Compile-time integer or duration arithmetic overflows.', 'Use smaller values.'],
    V008: ['Evaluation', 'Duration arithmetic yields a negative span, or a duration is scaled by a negative factor.', 'Keep spans non-negative.'],
    V012: ['Evaluation', 'Compile-time evaluation nests too deeply, usually through unbounded recursion.', 'Make the recursion end.'],
    V013: ['Evaluation', 'A value cannot be applied or compared at compile time.', 'Apply only transforms, lambdas, and template instances in compile-time positions.'],
    V015: ['Evaluation', 'A computed text pattern is malformed.', 'Correct the text the pattern is computed from.'],
    V016: ['Evaluation', 'An expansion produces one layout key twice.', 'Make the keys of the rows distinct.'],
    V017: ['Evaluation', 'A rule is added to an automaton that already holds it.', 'Remove the repeated item.'],
    V018: ['Evaluation', 'The bounds of a substring lie outside its text.', 'Keep 0 <= from <= to <= length.'],
    V019: ['Evaluation', 'A real value that is not finite is converted to an integer.', 'Avoid the division that produced it.'],
    W001: ['Evaluation', 'An override removes no inherited rule.', 'Use a plain item, or override the event an inherited rule is bound to.'],

    R001: ['Verification', 'A rule cited from the body of a rule, or by a stamped layout, is not in the rule registry.', 'Cite a rule of the rule file.'],
    R002: ['Verification', 'A stamped layout pairs a measure with a duration term it does not admit.', 'Temporal measures take a positive Duration::Fixed; every other measure takes Duration::Permanent.'],
    R003: ['Verification', 'The escalation ladder of a stamped layout is empty, has a non-positive rung, or a permanent rung before its end.', 'Give positive rungs; only the last may be permanent.'],
    R004: ['Verification', 'A stamped layout has a blank key.', 'Give the layout a key.'],
    R005: ['Verification', 'A stamped layout carries an annotation that is admitted on a sanction only.', 'Move the annotation to the sanction descriptor.'],
    R006: ['Verification', 'A sanction pairs a measure with a duration term it does not admit, or carries a tariff beside a measure that is never temporal.', 'Without a layout a temporal measure takes a positive Duration::Fixed and every other measure Duration::Permanent.'],
    R007: ['Verification', 'An annotation parameter of a sanction is out of range.', 'Correct the parameter.'],
    R008: ['Verification', 'The annotations of a sanction conflict, or lack a companion one of them requires.', 'Remove one side of the conflict or add the required annotation.'],
    R009: ['Verification', 'The system actor lacks a permission the sanction needs.', 'Grant the permission under alam.system.permissions in the configuration, or remove what needs it.'],
    R010: ['Verification', 'A literal text pattern has a shape whose matching cost can grow exponentially.', 'Remove the nested unbounded repetition or the repeated identical alternative.'],
    R011: ['Verification', 'The window of a trigger exceeds the limitation period of the primary rule of the sanction.', 'Shorten the window or cite a rule with a longer period.'],
    R012: ['Layout binding', 'A sanction names a layout that is not defined or is disabled.', 'Define the layout in the layout file or stamp it by an expansion; a layout with a malformed definition is disabled.'],
    R013: ['Layout binding', 'A fixed duration lies outside the guideline of the layout and no ground is stated.', 'Use the duration or a rung of the layout, or state the ground with Annotation::Depart; a quick fix adds it.'],
    W003: ['Verification', 'A rule is a member of no automaton and is never armed.', 'Add the rule to an automaton; a quick fix does so.'],
    W006: ['Verification', 'A sanction without a layout asks for escalation steps, which are not transported.', 'Issue the sanction under a layout that declares the ladder.'],
    W007: ['Verification', 'A check could not be established statically, because a field depends on the event or several fields vary by branch.', 'Make the fields static, or branch over whole sanctions so each is checked by itself.'],

    A001: ['Analyzer', 'Expressions or types nest deeper than the analyzer follows. The server reports no such code.', 'Flatten the construct.'],
    A002: ['Analyzer', 'An expression nests deeper than the type checker of the analyzer follows; the construct is not checked. The server reports no such code.', 'Flatten the expression, for example with bindings.'],
    A003: ['Analyzer', 'An imported source has errors, which are reported in that source. The server reports them at the import with the path prefixed.', 'Open the imported source and resolve its errors.'],
    A004: ['Analyzer', 'A rule that is not in the registry is cited where the server does not look: outside the bodies of rules, or in a unit with errors. The server reports no such code.', 'Cite a rule of the rule file; the citation fails once it is used.'],
});

/** Codes whose span marks text that has no effect; an editor may show it faded. */
const UNNECESSARY = Object.freeze(new Set(['E012', 'W003']));

/**
 * Describes a diagnostic code.
 *
 * @param {string} code the code
 * @returns {{code: string, phase: string, meaning: string, resolution: string}|null} the description, or null for a code the table does not hold
 */
function describe(code) {
    const entry = Object.hasOwn(TABLE, code) ? TABLE[code] : null;
    return entry === null ? null : { code, phase: entry[0], meaning: entry[1], resolution: entry[2] };
}

/**
 * Renders the description of a code as a Markdown page.
 *
 * @param {string} code the code
 * @returns {string|null} the page, or null for a code the table does not hold
 */
function render(code) {
    const entry = describe(code);
    return entry === null ? null : '# ' + entry.code + '\n\n**Phase:** ' + entry.phase + '\n\n' + entry.meaning + '\n\n**Resolution:** ' + entry.resolution + '\n';
}

module.exports = { UNNECESSARY, describe, render, codes: () => Object.keys(TABLE) };