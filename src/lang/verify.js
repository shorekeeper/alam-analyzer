'use strict';

/**
 * Static verification of the residual values of an evaluated unit: stamped layouts, the patterns rules match against, and every sanction descriptor a verdict can produce.
 *
 * The sanction walk follows the syntax reachable from a verdict value: the closure body, both sides of a composition, every branch of a select, every arm of a match, the bindings and body of a binding block, function constants applied by name, and the body a template instantiation selects. A field of a sanction literal is statically known when it reduces without the event: a literal, a constructor path, a constructor applied to known arguments, a constant, a template parameter of an instantiation with known arguments, or a binding of such a value. The reduction is deliberately no stronger than the one of the compiler, so nothing is reported here that the compiler accepts. A field written as select or match contributes one alternative per branch. When exactly one of measure and duration varies by branch, every invalid combination is an error; when both vary, a combination may be excluded by a shared condition, so it is an error only when every combination is invalid.
 *
 * What the walk establishes about each field of each sanction literal is kept as a fact: the statically known alternatives, as text and as terms, and whether an alternative depends on the event. A term is an object with 'value' for a scalar, with 'ctor' and 'args' for a constructor, an argument being null where it depends on the event, or with 'items' for a list of terms. A violation of the temporal invariant that arises on some branches only names those branches as related positions.
 *
 * Codes: R001 stamped layout that cites a rule the registry does not hold; R002 measure-duration invariant of a layout; R003 escalation ladder shape; R004 blank layout key; R005 command-scoped annotation on a layout; R006 temporal invariant of a sanction; R007 annotation parameter; R008 conflicting annotations, or an unmet requirement among the annotations of a sanction without a layout; R009 permission the system actor lacks for an annotation or for a directive the descriptor materialises to; R010 pattern with exponential backtracking cost; R011 trigger window beyond the limitation period of the primary rule of a sanction without a layout; W003 rule armed by no automaton; W006 escalation steps without a layout; W007 a check that cannot be established statically. W003 is not reported for a source in a subdirectory of the definitions directory: such a source is a library and is never planned as a unit.
 *
 * The module does not depend on the editor API.
 */

const duration = require('./duration');
const { V, equal, key, compare } = require('./evaluate');
const { CTOR_NAMES, permission } = require('./annotations');
const { children, spanOf } = require('./locate');
const regexHazard = require('./regex-hazard');
const T = require('./types');

const { TEMPORAL: MEASURES } = require('./measures');

/** Annotation constructors admissible on a layout. */
const LAYOUT_SCOPE = new Set([
    'Notify', 'Evidence', 'Escalate', 'Silent', 'Shadow', 'Ghost', 'Rubberband', 'Transcript', 'WarnFirst', 'Decay', 'Tariff', 'Probation',
]);

/** Deepest admitted nesting of template walks. */
const MAX_DEPTH = 48;

const INT32_MAX = 2147483647n;
const LIMITATION = /^(?:[0-9]+[smhdw])+$/;

/** Lexical state of the walk: the compile-time environment and the names bound only at dispatch. */
class Scope {

    constructor(env, dynamic) {
        this.env = env;
        this.dynamic = dynamic;
    }

    shadow(names) {
        return new Scope(this.env, new Set([...this.dynamic, ...names]));
    }

    bind(name, value) {
        const frame = this.env.child();
        frame.bind(name, value);
        const next = new Set(this.dynamic);
        next.delete(name);
        return new Scope(frame, next);
    }
}

function renderValue(v) {
    switch (v.tag) {
        case 'text': return JSON.stringify(v.value);
        case 'int': return String(v.value);
        case 'real': return String(v.value);
        case 'bool': return v.value ? 'true' : 'false';
        case 'dur': return duration.format(v.millis);
        case 'ruleid': return v.id;
        case 'variant': return v.fields.length === 0 ? v.ctor : v.ctor + '(' + v.fields.map(renderValue).join(', ') + ')';
        case 'list': return v.items.length === 0 ? '{}' : '{ ' + v.items.map(renderValue).join(', ') + ' }';
        case 'record': return v.type.name;
        default: return '?';
    }
}

/** Returns the term of a value: a constructor with its arguments, a list of terms, or a scalar. */
function termOf(v) {
    if (v.tag === 'variant') {
        return { ctor: v.ctor, args: v.fields };
    }
    return v.tag === 'list' ? { items: v.items.map(termOf) } : { value: v };
}

function renderShape(shape) {
    return shape.args.length === 0 ? shape.ctor : shape.ctor + '(' + shape.args.map((arg) => (arg === null ? '?' : renderValue(arg))).join(', ') + ')';
}

/** Returns the violation of the temporal invariant by one measure and one duration term, or null. Beside a layout the permanent term defers to the layout. */
function temporal(measure, term, bare) {
    if (term.ctor === 'Fixed') {
        if (MEASURES[measure] !== 'TEMPORAL') {
            return 'measure ' + measure + ' takes no fixed duration; it requires Duration::Permanent';
        }
        const span = term.args[0];
        return span !== null && span.tag === 'dur' && span.millis <= 0n ? 'the fixed duration of measure ' + measure + ' must be positive' : null;
    }
    return bare && MEASURES[measure] === 'TEMPORAL' ? 'temporal measure ' + measure + ' requires Duration::Fixed' : null;
}

/** Walk of the sanction descriptors of one rule. Single-use. */
class SanctionWalk {

    #unit;
    #rule;
    #spanMs;
    #seenValues = new Set();
    #seenInstances = new Set();
    #reported = new Set();
    #depth = 0;

    constructor(unit, rule) {
        this.#unit = unit;
        this.#rule = rule;
        // The span over which the trigger accrues events before it fires; zero for a trigger that fires on a single event.
        const trigger = rule.trigger;
        this.#spanMs = trigger.ctor === 'Repeated' ? trigger.fields[1].millis : trigger.ctor === 'Sequence' ? trigger.fields[0].millis : 0n;
    }

    run() {
        this.#walkValue(this.#rule.verdict);
    }

    // ------------------------------------------------------------------
    // Walk
    // ------------------------------------------------------------------

    #walkValue(v) {
        if (v.tag === 'closure') {
            if (!this.#seenValues.has(v)) {
                this.#seenValues.add(v);
                this.#walk(v.body, new Scope(v.env, new Set(v.params)));
            }
        } else if (v.tag === 'compose') {
            this.#walkValue(v.outer);
            this.#walkValue(v.inner);
        }
    }

    #isSanction(node) {
        const type = this.#unit.types.typeOf(node);
        return type !== null && type.tag === 'rec' && type.name === 'Sanction';
    }

    #walk(e, sc) {
        switch (e.kind) {
            case 'RecordLit':
                if (this.#isSanction(e)) {
                    this.#sanction(e, sc);
                }
                e.fields.forEach((f) => this.#walk(f.value, sc));
                return;
            case 'With':
                if (this.#isSanction(e)) {
                    this.#warn(e, 'a sanction built by record update is not verified statically');
                }
                this.#walk(e.base, sc);
                e.fields.forEach((f) => this.#walk(f.value, sc));
                return;
            case 'Lambda':
                this.#walk(e.body, sc.shadow(e.params));
                return;
            case 'Select':
                for (const branch of e.branches) {
                    this.#walk(branch.cond, sc);
                    this.#walk(branch.body, sc);
                }
                this.#walk(e.otherwise, sc);
                return;
            case 'Match':
                this.#walk(e.subject, sc);
                for (const arm of e.arms) {
                    if (arm.guard !== null) {
                        this.#walk(arm.guard, sc);
                    }
                    this.#walk(arm.body, sc);
                }
                return;
            case 'Where':
                this.#walk(e.body, this.#enter(e, sc, true));
                return;
            case 'Call':
                this.#walk(e.callee, sc);
                e.args.forEach((arg) => this.#walk(arg, sc));
                // A function constant applied by name is followed into its body; the visited set bounds the walk.
                if (e.callee.kind === 'NameRef' && !sc.dynamic.has(e.callee.name)) {
                    const fn = sc.env.lookup(e.callee.name);
                    if (fn !== undefined) {
                        this.#walkValue(fn);
                    }
                }
                return;
            case 'Instantiate':
                this.#instantiate(e, sc);
                return;
            case 'Member': {
                this.#walk(e.receiver, sc);
                const symbol = this.#unit.resolution.symbolAt(e.nameAt);
                if (symbol !== null && symbol.kind === 'transform') {
                    const inner = sc.env.lookup(e.name);
                    if (inner !== undefined) {
                        this.#walkValue(inner);
                    }
                }
                return;
            }
            case 'ListLit':
                e.items.forEach((item) => this.#walk(item, sc));
                return;
            case 'Binary':
                this.#walk(e.left, sc);
                this.#walk(e.right, sc);
                return;
            case 'Unary':
                this.#walk(e.operand, sc);
                return;
            default:
                // Literals and references carry no descriptor.
                return;
        }
    }

    /** Builds the scope of the body of a binding block. A binding that reduces statically is bound; any other binding makes its name opaque. */
    #enter(w, sc, walkValues) {
        let current = sc;
        for (const b of w.bindings) {
            if (walkValues) {
                this.#walk(b.value, current);
            }
            const v = this.#value(b.value, current);
            current = v !== null ? current.bind(b.name, v) : current.shadow([b.name]);
        }
        return current;
    }

    #instantiate(i, sc) {
        i.args.forEach((arg) => this.#walk(arg, sc));
        const template = i.target.kind === 'NameRef' ? this.#unit.resolution.symbolAt(i.target.at) : null;
        if (template === null || template.kind !== 'template' || template.node === null || this.#depth >= MAX_DEPTH) {
            return;
        }
        const names = template.node.params.map((p) => p.name);
        const args = i.args.map((arg) => this.#value(arg, sc));
        const known = args.every((arg) => arg !== null);
        const body = known ? this.#selectBody(template, args, sc) : null;
        this.#depth++;
        try {
            if (body === null) {
                // The selected body is not decidable, so every body is walked with the parameters opaque.
                if (!this.#seenInstances.has(template.name + '|?')) {
                    this.#seenInstances.add(template.name + '|?');
                    const opaque = sc.shadow(names);
                    this.#walk(template.node.body, opaque);
                    template.specs.forEach((spec) => this.#walk(spec.body, opaque));
                }
                return;
            }
            // A template that instantiates itself reaches a fixed argument vector or the depth bound; either ends the walk.
            const instance = template.name + '|' + args.map(key).join('|');
            if (this.#seenInstances.has(instance)) {
                return;
            }
            this.#seenInstances.add(instance);
            let inner = sc;
            names.forEach((name, k) => {
                inner = inner.bind(name, args[k]);
            });
            this.#walk(body, inner);
        } finally {
            this.#depth--;
        }
    }

    /** Selects the body an instantiation evaluates; null when a specialisation argument is not statically known. */
    #selectBody(template, args, sc) {
        for (const spec of template.specs) {
            let matches = true;
            for (let k = 0; k < spec.args.length && matches; k++) {
                const arg = spec.args[k];
                if (arg.kind === 'AnySpec') {
                    continue;
                }
                if (arg.kind === 'GivenSpec') {
                    const given = this.#value(arg.value, sc);
                    if (given === null) {
                        return null;
                    }
                    matches = equal(given, args[k]);
                    continue;
                }
                const lo = this.#value(arg.lo, sc);
                const hi = this.#value(arg.hi, sc);
                const low = lo === null ? null : compare(lo, args[k]);
                const high = hi === null ? null : compare(args[k], hi);
                if (low === null || high === null) {
                    return null;
                }
                matches = low <= 0 && high <= 0;
            }
            if (matches) {
                return spec.body;
            }
        }
        return template.node.body;
    }

    // ------------------------------------------------------------------
    // Static reduction
    // ------------------------------------------------------------------

    #value(e, sc) {
        switch (e.kind) {
            case 'IntLit': return V.int(e.value);
            case 'RealLit': return V.real(e.value);
            case 'BoolLit': return V.bool(e.value);
            case 'DurLit': return V.dur(e.millis);
            case 'TextLit': return V.text(e.value);
            case 'RuleLit': return V.ruleId(e.id);
            case 'NameRef': return sc.dynamic.has(e.name) ? null : sc.env.lookup(e.name) ?? null;
            case 'ListLit': {
                const items = e.items.map((item) => this.#value(item, sc));
                return items.includes(null) ? null : V.list(items);
            }
            case 'PathRef':
            case 'Call':
            case 'RecordLit': {
                const shape = this.#shape(e, sc);
                return shape !== null && !shape.args.includes(null) ? V.variant(shape.sum, shape.ctor, shape.args) : null;
            }
            default:
                return null;
        }
    }

    /** Reduces an expression to a constructor shape; the constructor may be known while an argument is not. */
    #shape(e, sc) {
        const { resolution, types } = this.#unit;
        const ctorAt = (path) => {
            const symbol = path.segments.length === 2 ? resolution.symbolAt(path.segmentAts[1]) : null;
            return symbol !== null && symbol.kind === 'constructor' ? symbol.subject : null;
        };
        switch (e.kind) {
            case 'PathRef': {
                const found = ctorAt(e);
                return found !== null && found.ctor.fields.length === 0 ? { sum: found.sum, ctor: found.ctor.name, args: [] } : null;
            }
            case 'Call': {
                const found = e.callee.kind === 'PathRef' ? ctorAt(e.callee) : null;
                return found === null ? null : { sum: found.sum, ctor: found.ctor.name, args: e.args.map((arg) => this.#value(arg, sc)) };
            }
            case 'RecordLit': {
                const type = types.typeOf(e);
                if (type === null || type.tag !== 'sum' || e.target === null || e.target.kind !== 'PathRef') {
                    return null;
                }
                const ctor = T.ctorOf(type, e.target.segments[1]);
                return {
                    sum: type,
                    ctor: ctor.name,
                    args: ctor.fields.map((field) => {
                        const init = e.fields.find((f) => f.name === field.name);
                        return init === undefined ? null : this.#value(init.value, sc);
                    }),
                };
            }
            case 'NameRef': {
                const v = this.#value(e, sc);
                return v !== null && v.tag === 'variant' ? { sum: v.sum, ctor: v.ctor, args: v.fields } : null;
            }
            default:
                return null;
        }
    }

    /** Peels the branching constructs off a field: one leaf per alternative. */
    #leaves(e, sc, out = []) {
        switch (e.kind) {
            case 'Select':
                e.branches.forEach((branch) => this.#leaves(branch.body, sc, out));
                this.#leaves(e.otherwise, sc, out);
                break;
            case 'Match':
                e.arms.forEach((arm) => this.#leaves(arm.body, sc, out));
                break;
            case 'Where':
                this.#leaves(e.body, this.#enter(e, sc, false), out);
                break;
            default:
                out.push({ expr: e, scope: sc });
        }
        return out;
    }

    /** Returns the shape of every alternative of a field, or null when an alternative has no static constructor. */
    #shapes(e, sc) {
        const out = this.#leaves(e, sc).map((leaf) => this.#shape(leaf.expr, leaf.scope));
        return out.includes(null) ? null : out;
    }

    #annotationSet(leaf) {
        if (leaf.expr.kind === 'ListLit') {
            const shapes = leaf.expr.items.map((item) => this.#shape(item, leaf.scope));
            return shapes.includes(null) ? null : shapes;
        }
        const v = this.#value(leaf.expr, leaf.scope);
        if (v === null || v.tag !== 'list' || v.items.some((item) => item.tag !== 'variant')) {
            return null;
        }
        return v.items.map((item) => ({ sum: item.sum, ctor: item.ctor, args: item.fields }));
    }

    // ------------------------------------------------------------------
    // Facts
    // ------------------------------------------------------------------

    #describe(e, sc) {
        const shape = this.#shape(e, sc);
        if (shape !== null) {
            return renderShape(shape);
        }
        if (e.kind === 'ListLit') {
            const items = e.items.map((item) => this.#describe(item, sc));
            return items.includes(null) ? null : items.length === 0 ? '{}' : '{ ' + items.join(', ') + ' }';
        }
        const v = this.#value(e, sc);
        return v === null ? null : renderValue(v);
    }

    /** Reduces an expression to a term, in the order the description of a field reduces it; null when nothing of it is statically known. */
    #term(e, sc) {
        const shape = this.#shape(e, sc);
        if (shape !== null) {
            return { ctor: shape.ctor, args: shape.args };
        }
        if (e.kind === 'ListLit') {
            return { items: e.items.map((item) => this.#term(item, sc)) };
        }
        const v = this.#value(e, sc);
        return v === null ? null : termOf(v);
    }

    /** Records what is statically known about one field initializer. A literal reached through several instantiations accumulates the alternatives of all of them. */
    #note(init, sc) {
        let fact = this.#unit.facts.get(init);
        if (fact === undefined) {
            fact = { alternatives: new Set(), dynamic: false, terms: new Map() };
            this.#unit.facts.set(init, fact);
        }
        for (const leaf of this.#leaves(init.value, sc)) {
            const text = this.#describe(leaf.expr, leaf.scope);
            if (text === null) {
                fact.dynamic = true;
            } else {
                fact.alternatives.add(text);
                // Alternatives of one text are one alternative; its term is kept once.
                if (!fact.terms.has(text)) {
                    fact.terms.set(text, this.#term(leaf.expr, leaf.scope));
                }
            }
        }
    }

    // ------------------------------------------------------------------
    // Descriptor checks
    // ------------------------------------------------------------------

    #sanction(lit, sc) {
        const fields = new Map(lit.fields.map((f) => [f.name, f.value]));
        lit.fields.forEach((f) => this.#note(f, sc));

        // The sanction has no layout when the layout field is provably blank on every alternative.
        const bare = this.#leaves(fields.get('layout'), sc).every((leaf) => {
            const v = this.#value(leaf.expr, leaf.scope);
            return v !== null && v.tag === 'text' && v.value.trim() === '';
        });

        const measureShapes = this.#shapes(fields.get('measure'), sc);
        const measures = measureShapes === null ? null : measureShapes.map((shape) => shape.ctor);
        const durations = this.#shapes(fields.get('duration'), sc);
        if (measures === null || durations === null) {
            this.#warn(lit, 'the measure or the duration depends on the event; the temporal invariant is not verified statically');
        } else {
            // The alternatives stand in the order of the leaves they were read from, so a violation can name the branches that make it.
            const measureLeaves = this.#leaves(fields.get('measure'), sc);
            const durationLeaves = this.#leaves(fields.get('duration'), sc);
            const problems = new Map();
            let invalid = 0;
            measures.forEach((measure, m) => {
                durations.forEach((term, d) => {
                    const problem = temporal(measure, term, bare);
                    if (problem !== null) {
                        invalid++;
                        if (!problems.has(problem)) {
                            problems.set(problem, this.#branches(
                                measures.length > 1 ? measureLeaves[m].expr : null, durations.length > 1 ? durationLeaves[d].expr : null));
                        }
                    }
                });
            });
            const independent = measures.length === 1 || durations.length === 1;
            if (invalid > 0 && (independent || invalid === measures.length * durations.length)) {
                problems.forEach((related, problem) => this.#error('R006', lit, problem, related));
            } else if (invalid > 0) {
                this.#warn(lit, 'the measure and the duration both vary by branch; their combinations are not verified statically');
            }
        }

        if (bare) {
            const escalations = this.#shapes(fields.get('escalation'), sc);
            if (escalations !== null && escalations.some((shape) => shape.ctor === 'Steps')) {
                this.#report('W006', lit, 'Escalation::Steps without a layout engages escalation with no ladder; the steps are not transported', false);
            }
        }

        let computed = false;
        for (const leaf of this.#leaves(fields.get('annotations'), sc)) {
            const set = this.#annotationSet(leaf);
            if (set === null) {
                computed = true;
            } else {
                this.#annotations(set, measures, bare, lit);
            }
        }
        if (computed) {
            this.#warn(lit, 'the annotation list is computed and is not verified statically');
        }
        this.#directives(fields, sc, bare, lit);
        if (bare) {
            this.#limitation(fields.get('cite'), sc, lit);
        } else {
            this.#noteUse(fields, sc, measures, durations, lit);
        }
    }

    #annotations(set, measures, bare, lit) {
        const policy = this.#unit.policy;
        const present = new Set();
        for (const shape of set) {
            if (shape.ctor === 'Tariff' && measures !== null && measures.every((measure) => MEASURES[measure] !== 'TEMPORAL')) {
                this.#error('R006', lit, 'Annotation::Tariff applies only to temporal measures');
            }
            // The count is the one annotation parameter a descriptor can state out of range; every other parameter is valid by its type.
            const count = shape.ctor === 'WarnFirst' ? shape.args[0] : null;
            if (count !== null && count.tag === 'int') {
                if (count.value > INT32_MAX) {
                    this.#error('R007', lit, "@warn-first not an integer: '" + count.value + "'");
                } else if (count.value <= 0n) {
                    this.#error('R007', lit, '@warn-first must be a positive integer');
                }
            }
            const name = CTOR_NAMES[shape.ctor];
            if (name === undefined) {
                // The constructor materialises to an override and names no annotation.
                continue;
            }
            present.add(name);
            if (policy !== null && !policy.grants(permission(name))) {
                this.#error('R009', lit, "the system actor lacks '" + permission(name) + "', required by Annotation::" + shape.ctor);
            }
        }
        if (policy === null) {
            return;
        }
        const expanded = policy.closure(present);
        const conflict = policy.firstConflict(expanded);
        if (conflict !== null) {
            this.#error('R008', lit, 'annotations @' + conflict[0] + ' and @' + conflict[1] + ' conflict');
        }
        // A layout may supply a required companion, so requirements are judged only without one.
        const missing = bare ? policy.firstMissing(expanded) : null;
        if (missing !== null) {
            this.#error('R008', lit, '@' + missing[0] + ' requires @' + missing[1]);
        }
    }

    /** Checks the grants behind the directives a descriptor materialises to, beyond its annotations: the measure of a sanction without a layout, a citation, and staff attribution. */
    #directives(fields, sc, bare, lit) {
        const policy = this.#unit.policy;
        if (policy === null) {
            return;
        }
        const demand = (name, what) => {
            if (!policy.grants(permission(name))) {
                this.#error('R009', lit, "the system actor lacks '" + permission(name) + "', required by " + what);
            }
        };
        if (bare) {
            demand('measure', 'a sanction without a layout');
        }
        const cited = this.#leaves(fields.get('cite'), sc).some((leaf) => {
            if (leaf.expr.kind === 'ListLit') {
                return leaf.expr.items.length > 0;
            }
            const v = this.#value(leaf.expr, leaf.scope);
            return v !== null && v.tag === 'list' && v.items.length > 0;
        });
        if (cited) {
            demand('count', 'a citation');
        }
        const staff = this.#leaves(fields.get('attribution'), sc).some((leaf) => {
            const shape = this.#shape(leaf.expr, leaf.scope);
            return shape !== null && shape.ctor === 'Staff';
        });
        if (staff) {
            demand('as', 'Attribution::Staff');
        }
    }

    /** Records what a sanction under a layout asks of that layout. A layout that depends on the event cannot be looked up, so it is reported and nothing is recorded. */
    #noteUse(fields, sc, measures, durations, lit) {
        const keys = [];
        for (const leaf of this.#leaves(fields.get('layout'), sc)) {
            const v = this.#value(leaf.expr, leaf.scope);
            if (v === null || v.tag !== 'text') {
                this.#warn(lit, 'the layout depends on the event; the sanction is not verified against it statically');
                return;
            }
            // The key is trimmed as materialisation trims it; a blank alternative is a branch without a layout.
            const layoutKey = v.value.trim();
            if (layoutKey !== '' && !keys.includes(layoutKey)) {
                keys.push(layoutKey);
            }
        }
        const terms = (durations ?? []).map((term) => {
            const fixed = term.ctor === 'Fixed';
            const span = fixed ? term.args[0] : null;
            return { fixed, span: span !== null && span.tag === 'dur' ? span.millis : null };
        });
        // A ground whose text depends on the event is taken as stated; a blank one states nothing.
        const grounded = (shape) => {
            if (shape.ctor !== 'Depart') {
                return false;
            }
            const text = shape.args.length === 0 ? null : shape.args[0];
            return text === null || text.tag !== 'text' || text.value.trim() !== '';
        };
        const grounds = [];
        for (const leaf of this.#leaves(fields.get('annotations'), sc)) {
            const set = this.#annotationSet(leaf);
            if (set !== null) {
                grounds.push(set.some(grounded));
            }
        }
        this.#unit.uses.push({ rule: this.#rule.name, lit, spanMs: this.#spanMs, keys, measures: measures ?? [], terms, grounds });
    }

    /** Holds the trigger window to the limitation period of the primary rule, the first rule the sanction cites. */
    #limitation(cite, sc, lit) {
        const rules = this.#unit.rules;
        if (this.#spanMs <= 0n || rules === null) {
            return;
        }
        for (const leaf of this.#leaves(cite, sc)) {
            let first = null;
            if (leaf.expr.kind === 'ListLit') {
                first = leaf.expr.items.length === 0 ? null : this.#value(leaf.expr.items[0], leaf.scope);
            } else {
                const v = this.#value(leaf.expr, leaf.scope);
                first = v !== null && v.tag === 'list' && v.items.length > 0 ? v.items[0] : null;
            }
            const rule = first !== null && first.tag === 'ruleid' ? rules.get(first.id) : undefined;
            const period = rule === undefined || rule.limitation === null ? '' : rule.limitation.toLowerCase();
            if (!LIMITATION.test(period)) {
                continue;
            }
            const limit = duration.millis(period);
            if (limit > 0n && this.#spanMs > limit) {
                this.#error('R011', lit, 'the trigger window of ' + duration.format(this.#spanMs) + ' exceeds the limitation period of '
                    + duration.format(limit) + ' of rule ' + first.id);
            }
        }
    }

    // ------------------------------------------------------------------
    // Reporting
    // ------------------------------------------------------------------

    /** Returns the related positions of the branches that make a violation: the alternative of each field that varies; undefined when neither does. */
    #branches(measure, term) {
        const { tokens } = this.#unit;
        const out = [];
        if (measure !== null) {
            out.push({ span: lineSpan(tokens, measure), message: 'the measure of this branch' });
        }
        if (term !== null) {
            out.push({ span: lineSpan(tokens, term), message: 'the duration of this branch' });
        }
        return out.length === 0 ? undefined : out;
    }

    #report(code, lit, message, error, related) {
        // One literal is reached once per instantiation that shares it; an identical finding is reported once per rule.
        const id = code + ':' + lit.at + ':' + message;
        if (this.#reported.has(id)) {
            return;
        }
        this.#reported.add(id);
        const { tokens, diagnostics } = this.#unit;
        const text = "rule '" + this.#rule.name + "': " + message;
        if (error) {
            diagnostics.error(code, tokens.span(lit.at), text, related);
        } else {
            diagnostics.warning(code, tokens.span(lit.at), text);
        }
    }

    #error(code, lit, message, related) {
        this.#report(code, lit, message, true, related);
    }

    #warn(lit, message) {
        this.#report('W007', lit, message, false);
    }
}

function lineSpan(tokens, node) {
    return spanOf(tokens, node.first, tokens.endLine(node.last) === tokens.line(node.first) ? node.last : node.first);
}

function verifyLayout(unit, layout) {
    const { tokens, diagnostics } = unit;
    const at = lineSpan(tokens, layout.node);
    const [keyValue, cited, , measure, term, escalation, annotations] = layout.value.fields;
    const layoutKey = keyValue.value;
    if (layoutKey.trim() === '') {
        diagnostics.error('R004', at, 'layout key is blank');
        return;
    }
    const prefix = "layout '" + layoutKey + "': ";
    if (unit.rules !== null && !unit.rules.has(cited.id)) {
        diagnostics.error('R001', at, "layout '" + layoutKey + "' cites unknown rule '" + cited.id + "'");
    }
    if (MEASURES[measure.ctor] === 'TEMPORAL') {
        if (term.ctor !== 'Fixed') {
            diagnostics.error('R002', at, prefix + 'temporal measure ' + measure.ctor + ' requires Duration::Fixed');
        } else if (term.fields[0].millis <= 0n) {
            diagnostics.error('R002', at, prefix + 'duration must be positive');
        }
    } else if (term.ctor !== 'Permanent') {
        diagnostics.error('R002', at, prefix + 'measure ' + measure.ctor + ' requires Duration::Permanent');
    }
    if (escalation.ctor === 'Steps') {
        const steps = escalation.fields[0].items;
        if (steps.length === 0) {
            diagnostics.error('R003', at, prefix + 'escalation ladder is empty');
        }
        steps.forEach((rung, i) => {
            if (rung.ctor === 'Permanent') {
                if (i !== steps.length - 1) {
                    diagnostics.error('R003', at, prefix + 'only the final rung may be permanent');
                }
            } else if (rung.fields[0].millis <= 0n) {
                diagnostics.error('R003', at, prefix + 'rung ' + (i + 1) + ' must be positive');
            }
        });
    }
    for (const annotation of annotations.items) {
        if (!LAYOUT_SCOPE.has(annotation.ctor)) {
            diagnostics.error('R005', at, prefix + "carries command-scoped annotation '" + annotation.ctor + "'");
        }
    }
}

function closuresOf(value, out) {
    if (value.tag === 'closure') {
        out.push(value);
    } else if (value.tag === 'compose') {
        closuresOf(value.outer, out);
        closuresOf(value.inner, out);
    }
    return out;
}

/** Scans what is reachable from the guards, verdicts, and step guards of the rules: literal patterns are tested for hazards, and the rule-identifier literals are collected and returned. Which body an instantiation selects depends on argument values, so every body of an instantiated template is scanned, once per template. */
function verifyPatterns(unit, rules) {
    const { tokens, resolution, diagnostics } = unit;
    const walked = new Set();
    const cited = new Set();
    for (const rule of rules) {
        const roots = closuresOf(rule.guard, closuresOf(rule.verdict, []));
        if (rule.trigger.ctor === 'Sequence') {
            rule.trigger.fields[2].items.forEach((step) => closuresOf(step.guard, roots));
        }
        const work = roots.map((closure) => closure.body);
        while (work.length > 0) {
            const node = work.pop();
            if (node.kind === 'RuleLit') {
                cited.add(node);
            } else if (node.kind === 'Binary' && node.op === 'MATCHES' && node.right.kind === 'TextLit') {
                const hazard = regexHazard.check(node.right.value);
                if (hazard !== null) {
                    diagnostics.error('R010', tokens.span(node.right.at), "rule '" + rule.name + "' matches against a pattern with " + hazard);
                }
            } else if (node.kind === 'Instantiate' && node.target.kind === 'NameRef') {
                const template = resolution.symbolAt(node.target.at);
                if (template !== null && template.kind === 'template' && template.node !== null && !walked.has(template)) {
                    walked.add(template);
                    work.push(template.node.body, ...template.specs.map((spec) => spec.body));
                }
            }
            for (const child of children(node)) {
                work.push(child.node);
            }
        }
    }
    return cited;
}

/**
 * Verifies the residual values of an evaluated unit.
 *
 * @param {import('./tokens').TokenBuffer} tokens the token buffer
 * @param {object} resolution the name resolution of the unit
 * @param {object} types the product of type checking
 * @param {object} evaluation the product of evaluation
 * @param {object} context the analysis context; its rule registry supplies limitation periods, its policy the annotation relations and the grants of the system actor, and its origin tells a library from a unit
 * @param {import('./diagnostics').Diagnostics} diagnostics the sink receiving verification diagnostics
 * @returns {{uses: Array<object>, cited: Set<object>, factOf: function(object): ({alternatives: Array<string>, dynamic: boolean, terms: Array<object>}|null)}} what the sanctions issued under a layout ask of their layouts, for {@link module:lang/binding}, the rule-identifier literals reachable from the bodies of the rules, and the lookup from a field initializer of a sanction literal to what is statically known about it; null for a node the walk did not reach
 */
function verify(tokens, resolution, types, evaluation, context, diagnostics) {
    const facts = new Map();
    const unit = { tokens, resolution, types, diagnostics, facts, uses: [], rules: context.rules ?? null, policy: context.policy ?? null };
    const rules = [...evaluation.rules.values(), ...evaluation.expandedRules];
    rules.forEach((rule) => new SanctionWalk(unit, rule).run());
    evaluation.layouts.forEach((layout) => verifyLayout(unit, layout));
    const cited = verifyPatterns(unit, rules);

    // An automaton that did not evaluate may arm any rule, so membership is judged only over a unit that evaluated in full.
    const library = typeof context.origin === 'string' && context.origin.includes('/');
    if (evaluation.complete && !library) {
        const armed = new Set();
        for (const members of evaluation.automata.values()) {
            members.forEach((rule) => armed.add(rule.name));
        }
        for (const [name, rule] of evaluation.rules) {
            if (!armed.has(name)) {
                diagnostics.warning('W003', tokens.span(rule.node.nameAt), "rule '" + name + "' is a member of no automaton and is never armed");
            }
        }
    }
    return Object.freeze({
        uses: unit.uses,
        cited,
        factOf: (init) => {
            const fact = facts.get(init);
            return fact === undefined ? null : { alternatives: [...fact.alternatives], dynamic: fact.dynamic, terms: [...fact.terms.values()] };
        },
    });
}

module.exports = { verify };