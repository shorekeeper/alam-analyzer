'use strict';

/**
 * Compile-time evaluation of a checked unit.
 *
 * Declarations are evaluated in source order against a root environment that grows as they evaluate. Constants, matrices, and transforms bind their values by name. Templates stay symbolic and are instantiated where a compile-time position names them: the arguments are evaluated, the first matching specialisation is selected, the constraints of the primary are tested, and the result is held per template and argument key. A rule reduces its trigger to data, validates the trigger against its events, and captures guard and verdict as closures without running them. An expansion applies a transform to every row of a matrix and collects the layouts and rules it yields. An automaton resolves to an ordered rule list.
 *
 * A value is a plain object discriminated by 'tag': 'bool', 'int' (a BigInt), 'real', 'text', 'dur' (BigInt milliseconds), 'ruleid', 'variant', 'record', 'list', 'step', 'closure', 'compose', 'builtin', 'always', and 'rule'.
 *
 * The evaluator runs only over a unit that parsed, resolved, and type-checked without an error, so it reads shapes without defence. A declaration that fails is reported and abandoned; a declaration whose value cannot be known here is abandoned without a diagnostic, and so is everything that reads it. That is the case for a name an imported source declares, for a text match whose pattern lies outside what {@link module:lang/pattern} holds portable between the pattern dialect of the server and the one available here, and for a real number whose text form differs between the two platforms.
 *
 * Codes: V001 invalid trigger shape; V002 invalid sequence steps; V003 template constraint not satisfied; V005 division by zero; V006 integer or duration overflow; V008 invalid duration arithmetic; V012 evaluation depth exceeded; V013 value not applicable; V015 invalid computed text pattern; V016 duplicate layout key; V017 duplicate automaton member; V018 substring bounds; V019 non-finite real; W001 override removed no inherited rule.
 *
 * The module does not depend on the editor API.
 */

const duration = require('./duration');
const { spanOf } = require('./locate');
const textPattern = require('./pattern');
const T = require('./types');

/** Control-flow sentinel of a declaration whose value is not known here; nothing is reported. */
const SKIP = Object.freeze({ skip: true });

/** Control-flow sentinel of a declaration abandoned after a diagnostic. */
const ABORT = Object.freeze({ abort: true });

/** Deepest admitted nesting of applications and instantiations. */
const MAX_APPLY = 512;

/** Deepest admitted nesting of expression evaluations; it keeps the recursion inside the stack whatever the applications nest. */
const MAX_FRAMES = 1500;

const INT_MIN = -(2n ** 63n);
const INT_MAX = 2n ** 63n - 1n;
const MAX_COUNT = 10000n;

/** A chained evaluation environment: names bound in a frame, looked up through the chain. */
class Env {

    #parent;
    #bindings = new Map();

    constructor(parent) {
        this.#parent = parent;
    }

    /** Creates a child frame of this environment. */
    child() {
        return new Env(this);
    }

    /** Binds a name in this frame. */
    bind(name, value) {
        this.#bindings.set(name, value);
    }

    /** Resolves a name through the chain; undefined when unbound. */
    lookup(name) {
        for (let env = this; env !== null; env = env.#parent) {
            const value = env.#bindings.get(name);
            if (value !== undefined) {
                return value;
            }
        }
        return undefined;
    }
}

const TRUE = Object.freeze({ tag: 'bool', value: true });
const FALSE = Object.freeze({ tag: 'bool', value: false });
const ALWAYS = Object.freeze({ tag: 'always' });

/** Constructors of values. */
const V = Object.freeze({
    bool: (value) => (value ? TRUE : FALSE),
    int: (value) => ({ tag: 'int', value }),
    real: (value) => ({ tag: 'real', value }),
    text: (value) => ({ tag: 'text', value }),
    dur: (millis) => ({ tag: 'dur', millis }),
    ruleId: (id) => ({ tag: 'ruleid', id }),
    variant: (sum, ctor, fields) => ({ tag: 'variant', sum, ctor, fields }),
    record: (type, fields) => ({ tag: 'record', type, fields }),
    list: (items) => ({ tag: 'list', items }),
    step: (event, guard) => ({ tag: 'step', event, guard }),
    closure: (params, body, env) => ({ tag: 'closure', params, body, env }),
    compose: (outer, inner) => ({ tag: 'compose', outer, inner }),
    builtin: (name) => ({ tag: 'builtin', name }),
    always: () => ALWAYS,
});

function allEqual(a, b) {
    return a.length === b.length && a.every((item, i) => equal(item, b[i]));
}

/**
 * Structural value equality. Function values compare by identity.
 *
 * @param {object} a first value
 * @param {object} b second value
 * @returns {boolean} true when the values are equal
 */
function equal(a, b) {
    if (a === b) {
        return true;
    }
    if (a.tag !== b.tag) {
        return false;
    }
    switch (a.tag) {
        case 'bool':
        case 'int':
        case 'real':
        case 'text':
            return a.value === b.value;
        case 'ruleid': return a.id === b.id;
        case 'dur': return a.millis === b.millis;
        case 'variant': return a.sum.name === b.sum.name && a.ctor === b.ctor && allEqual(a.fields, b.fields);
        case 'record': return a.type.name === b.type.name && allEqual(a.fields, b.fields);
        case 'list': return allEqual(a.items, b.items);
        case 'step': return a.event.name === b.event.name && equal(a.guard, b.guard);
        default: return false;
    }
}

/**
 * Renders the canonical key of a value: two values of the forms that occur as instantiation arguments render equal keys exactly when they are equal.
 *
 * @param {object} v the value
 * @returns {string} the key
 */
function key(v) {
    switch (v.tag) {
        case 'bool': return v.value ? '#t' : '#f';
        case 'int': return 'i' + v.value;
        case 'real': return 'r' + v.value;
        case 'text': return 't' + v.value.length + ':' + v.value;
        case 'ruleid': return 'p' + v.id;
        case 'dur': return 'd' + v.millis;
        case 'variant': return 'v' + v.sum.name + ':' + v.ctor + '(' + v.fields.map(key).join(',') + ')';
        case 'record': return 'c' + v.type.name + '(' + v.fields.map(key).join(',') + ')';
        case 'list': return '[' + v.items.map(key).join(',') + ']';
        case 'step': return 's' + v.event.name;
        default: return '@';
    }
}

/**
 * Compares two values of one ordered type.
 *
 * @param {object} l the left value
 * @param {object} r the right value
 * @returns {number|null} a negative, zero, or positive number, or null when the values are not of one ordered type
 */
function compare(l, r) {
    if (l.tag !== r.tag) {
        return null;
    }
    if (l.tag === 'int' || l.tag === 'real') {
        return l.value < r.value ? -1 : l.value > r.value ? 1 : 0;
    }
    if (l.tag === 'dur') {
        return l.millis < r.millis ? -1 : l.millis > r.millis ? 1 : 0;
    }
    return null;
}

/** Renders a scalar or sum value the way the text() intrinsic does; null when the form is not known to agree with the compiler. */
function renderText(v) {
    switch (v.tag) {
        case 'text': return v.value;
        case 'int': return String(v.value);
        case 'bool': return v.value ? 'true' : 'false';
        case 'dur': return duration.format(v.millis);
        case 'ruleid': return v.id;
        case 'variant': return v.ctor;
        case 'real': {
            const magnitude = Math.abs(v.value);
            // Outside this range the compiler switches to exponent notation, whose form is not reproduced here.
            if (!Number.isFinite(v.value) || (magnitude !== 0 && (magnitude < 1e-3 || magnitude >= 1e7))) {
                return null;
            }
            return Number.isInteger(v.value) ? v.value.toFixed(1) : String(v.value);
        }
        default: return null;
    }
}

/** Mutable state of one evaluation. Single-use. */
class Evaluator {

    #t;
    #res;
    #types;
    #diags;
    #root = new Env(null);
    #constants = new Map();
    #layouts = [];
    #layoutKeys = new Set();
    #rules = new Map();
    #expanded = [];
    #automata = new Map();
    #memo = new Map();
    #applyDepth = 0;
    #frames = 0;
    #complete = true;
    #layoutsKnown = true;

    constructor(tokens, resolution, types, diagnostics) {
        this.#t = tokens;
        this.#res = resolution;
        this.#types = types;
        this.#diags = diagnostics;
    }

    run(declarations) {
        for (const d of declarations) {
            this.#applyDepth = 0;
            this.#frames = 0;
            try {
                this.#declare(d);
            } catch (error) {
                if (error !== SKIP && error !== ABORT) {
                    throw error;
                }
                this.#complete = false;
                // An expansion that did not evaluate may stamp layouts this evaluation does not hold.
                if (d.kind === 'Expand') {
                    this.#layoutsKnown = false;
                }
            }
        }
        return Object.freeze({
            complete: this.#complete,
            layoutsKnown: this.#layoutsKnown,
            constants: this.#constants,
            layouts: this.#layouts,
            rules: this.#rules,
            expandedRules: this.#expanded,
            automata: this.#automata,
        });
    }

    // ------------------------------------------------------------------
    // Declarations
    // ------------------------------------------------------------------

    #declare(d) {
        switch (d.kind) {
            case 'Const': {
                const value = this.#eval(d.init, this.#root);
                this.#constants.set(d.name, value);
                this.#root.bind(d.name, value);
                return;
            }
            case 'Matrix': {
                const row = this.#symbol(d.nameAt).rowType;
                const items = d.rows.map((r) => V.record(row, r.cells.map((cell) => this.#eval(cell, this.#root))));
                this.#root.bind(d.name, V.list(items));
                return;
            }
            case 'Transform':
                this.#root.bind(d.name, this.#eval(d.body, this.#root));
                return;
            case 'Rule': {
                const events = this.#symbol(d.nameAt).events;
                const fields = { trigger: this.#eval(d.trigger, this.#root), guard: null, verdict: null };
                const at = this.#span(d.first, d.nameAt);
                this.#validateTrigger(fields.trigger, events, at);
                fields.guard = this.#eval(d.guard, this.#root);
                fields.verdict = this.#eval(d.verdict, this.#root);
                this.#rules.set(d.name, { tag: 'rule', name: d.name, events, ...fields, exclusive: d.exclusive, node: d });
                return;
            }
            case 'Expand':
                this.#expand(d);
                return;
            case 'Automaton':
                this.#automaton(d);
                return;
            default:
                // Imports, schemas, and templates contribute no value by themselves.
                return;
        }
    }

    #symbol(at) {
        const symbol = this.#res.symbolAt(at);
        if (symbol === null) {
            throw SKIP;
        }
        return symbol;
    }

    #validateTrigger(trigger, events, at) {
        if (trigger.tag !== 'variant' || trigger.sum.name !== 'Trigger') {
            this.#fail('V001', at, 'the trigger expression did not reduce to a trigger value');
        }
        const single = (what) => {
            if (events.length !== 1) {
                this.#fail('V001', at, what + ' trigger observes exactly one event; the rule declares ' + events.length);
            }
        };
        const positive = (span) => {
            if (span.millis <= 0n) {
                this.#fail('V001', at, 'the window span must be a positive finite duration');
            }
        };
        switch (trigger.ctor) {
            case 'Atomic':
                single('an atomic');
                return;
            case 'Cooled':
                single('a cooled');
                positive(trigger.fields[0]);
                return;
            case 'Repeated': {
                single('a repeated');
                const count = trigger.fields[0].value;
                if (count < 1n || count > MAX_COUNT) {
                    this.#fail('V001', at, 'recurrence count ' + count + ' is outside the supported range [1, 10000]');
                }
                positive(trigger.fields[1]);
                return;
            }
            case 'Sequence': {
                positive(trigger.fields[0]);
                const steps = trigger.fields[2].items;
                if (steps.length < 2) {
                    this.#fail('V002', at, 'a sequence trigger requires at least two steps');
                }
                if (steps.length !== events.length) {
                    this.#fail('V002', at, 'the sequence declares ' + steps.length + ' step(s); the rule declares ' + events.length + ' event(s)');
                }
                steps.forEach((step, i) => {
                    if (step.event.name !== events[i].name) {
                        this.#fail('V002', at, 'step ' + (i + 1) + " observes '" + step.event.name + "' but the rule declares '"
                            + events[i].name + "' at that position");
                    }
                });
                return;
            }
            default:
                this.#fail('V001', at, "unrecognised trigger constructor '" + trigger.ctor + "'");
        }
    }

    #expand(d) {
        const call = d.application;
        const fn = this.#eval(call.callee, this.#root);
        const rows = this.#eval(call.args[0], this.#root);
        // Rules an expansion yields are named after the transform at the root of the applied expression.
        let head = call.callee;
        while (head.kind === 'Member') {
            head = head.receiver;
        }
        const base = head.kind === 'NameRef' ? head.name : 'expand';
        let index = 0;
        for (const row of rows.items) {
            const produced = this.#apply(fn, [row], call);
            if (produced.tag === 'record' && produced.type.name === 'Layout') {
                const layoutKey = produced.fields[0].value;
                if (this.#layoutKeys.has(layoutKey)) {
                    this.#diags.error('V016', this.#of(d), "duplicate layout key '" + layoutKey + "' produced by expansion");
                    this.#complete = false;
                    continue;
                }
                this.#layoutKeys.add(layoutKey);
                this.#layouts.push({ value: produced, node: d });
            } else if (produced.tag === 'rule') {
                this.#expanded.push({ ...produced, name: base + '#' + index, node: d });
            } else {
                this.#fail('V013', this.#of(d), 'expansion produced an unexpected value kind');
            }
            index++;
        }
    }

    #automaton(d) {
        const current = new Map();
        if (d.parent !== null) {
            const parent = this.#automata.get(d.parent);
            if (parent === undefined) {
                // The parent did not evaluate; what this automaton inherits is not known.
                throw SKIP;
            }
            for (const rule of parent) {
                current.set(rule.name, rule);
            }
        }
        for (const item of d.items) {
            const rule = this.#rules.get(item.rule);
            if (rule === undefined) {
                // The rule did not evaluate or is declared by an imported source; the automaton cannot be resolved.
                throw SKIP;
            }
            if (item.kind === 'Use') {
                if (current.has(item.rule)) {
                    this.#fail('V017', this.#span(item.first, item.last), "rule '" + item.rule + "' is already a member of automaton '" + d.name + "'");
                }
                current.set(item.rule, rule);
                continue;
            }
            let removed = 0;
            for (const [name, member] of current) {
                if (member.events[0].name === item.event) {
                    current.delete(name);
                    removed++;
                }
            }
            if (removed === 0) {
                this.#diags.warning('W001', this.#span(item.first, item.last), "override on '" + item.event + "' removed no inherited rule");
            }
            current.set(item.rule, rule);
        }
        this.#automata.set(d.name, [...current.values()]);
    }

    // ------------------------------------------------------------------
    // Expressions
    // ------------------------------------------------------------------

    #eval(e, env) {
        if (++this.#frames > MAX_FRAMES) {
            this.#frames--;
            this.#fail('V012', this.#of(e), 'evaluation depth exceeded ' + MAX_APPLY);
        }
        try {
            return this.#evalInner(e, env);
        } finally {
            this.#frames--;
        }
    }

    #evalInner(e, env) {
        switch (e.kind) {
            case 'IntLit': return V.int(e.value);
            case 'RealLit': return V.real(e.value);
            case 'BoolLit': return V.bool(e.value);
            case 'DurLit': return V.dur(e.millis);
            case 'TextLit': return V.text(e.value);
            case 'RuleLit': return V.ruleId(e.id);
            case 'NameRef': return this.#name(e, env);
            case 'PathRef': {
                const symbol = this.#symbol(e.segmentAts[1]);
                if (symbol.kind === 'guard') {
                    return ALWAYS;
                }
                if (symbol.kind !== 'constructor') {
                    throw SKIP;
                }
                return V.variant(symbol.subject.sum, symbol.subject.ctor.name, []);
            }
            case 'Member': return this.#member(e, env);
            case 'Call': return this.#call(e, env);
            case 'Instantiate': return this.#instantiate(e, env);
            case 'RecordLit': return this.#record(e, env);
            case 'ListLit': return V.list(e.items.map((item) => this.#eval(item, env)));
            case 'Lambda': return V.closure(e.params, e.body, env);
            case 'Match': return this.#match(e, env);
            case 'Select': {
                for (const branch of e.branches) {
                    if (this.#eval(branch.cond, env).value) {
                        return this.#eval(branch.body, env);
                    }
                }
                return this.#eval(e.otherwise, env);
            }
            case 'Where': {
                // Bindings are evaluated once each, in order, each visible to the next.
                const frame = env.child();
                for (const b of e.bindings) {
                    frame.bind(b.name, this.#eval(b.value, frame));
                }
                return this.#eval(e.body, frame);
            }
            case 'Binary': return this.#binary(e, env);
            case 'Unary': return this.#unary(e, env);
            case 'With': {
                const base = this.#eval(e.base, env);
                const fields = [...base.fields];
                for (const f of e.fields) {
                    fields[base.type.fields.findIndex((candidate) => candidate.name === f.name)] = this.#eval(f.value, env);
                }
                return V.record(base.type, fields);
            }
            default:
                throw SKIP;
        }
    }

    #name(n, env) {
        const symbol = this.#symbol(n.at);
        let value;
        if (symbol.kind === 'parameter' || symbol.kind === 'binding' || symbol.kind === 'template-parameter') {
            value = env.lookup(n.name);
        } else if (symbol.kind === 'function') {
            return V.builtin(n.name);
        } else {
            value = this.#root.lookup(n.name);
        }
        if (value === undefined) {
            throw SKIP;
        }
        return value;
    }

    #member(m, env) {
        const symbol = this.#res.symbolAt(m.nameAt);
        if (symbol !== null && symbol.kind === 'transform') {
            const outer = this.#eval(m.receiver, env);
            const inner = this.#root.lookup(symbol.name);
            if (inner === undefined) {
                throw SKIP;
            }
            return V.compose(outer, inner);
        }
        const receiver = this.#eval(m.receiver, env);
        const index = receiver.tag === 'record' ? receiver.type.fields.findIndex((f) => f.name === m.name) : -1;
        if (index < 0) {
            throw SKIP;
        }
        return receiver.fields[index];
    }

    #call(c, env) {
        const callee = c.callee;
        if (callee.kind === 'NameRef') {
            const symbol = this.#res.symbolAt(callee.at);
            if (symbol !== null && symbol.kind === 'intrinsic') {
                return this.#intrinsic(symbol.name, c.args.map((arg) => this.#eval(arg, env)), c);
            }
        }
        // Positional construction of a variant is a value build, not an application.
        if (callee.kind === 'PathRef' && callee.segments.length === 2) {
            const symbol = this.#res.symbolAt(callee.segmentAts[1]);
            if (symbol !== null && symbol.kind === 'constructor' && symbol.subject.ctor.fields.length > 0) {
                return V.variant(symbol.subject.sum, symbol.subject.ctor.name, c.args.map((arg) => this.#eval(arg, env)));
            }
        }
        const fn = this.#eval(callee, env);
        return this.#apply(fn, c.args.map((arg) => this.#eval(arg, env)), c);
    }

    #apply(fn, args, node) {
        if (++this.#applyDepth > MAX_APPLY) {
            this.#applyDepth--;
            this.#fail('V012', this.#of(node), 'evaluation depth exceeded ' + MAX_APPLY);
        }
        try {
            switch (fn.tag) {
                case 'closure': {
                    const frame = fn.env.child();
                    fn.params.forEach((name, i) => frame.bind(name, args[i]));
                    return this.#eval(fn.body, frame);
                }
                case 'compose':
                    return this.#apply(fn.outer, [this.#apply(fn.inner, args, node)], node);
                case 'always':
                    return TRUE;
                default:
                    return this.#fail('V013', this.#of(node), 'the value is not applicable at compile time');
            }
        } finally {
            this.#applyDepth--;
        }
    }

    #instantiate(i, env) {
        const template = this.#symbol(i.target.at);
        if (template.kind !== 'template' || template.node === null) {
            // A template of an imported source has no body here.
            throw SKIP;
        }
        const args = i.args.map((arg) => this.#eval(arg, env));
        const argsKey = args.map(key).join('|');
        let held = this.#memo.get(template);
        if (held === undefined) {
            held = new Map();
            this.#memo.set(template, held);
        }
        const cached = held.get(argsKey);
        if (cached !== undefined) {
            return cached;
        }
        // A template that instantiates itself with the same arguments never reaches the cache; the bound ends it.
        if (++this.#applyDepth > MAX_APPLY) {
            this.#applyDepth--;
            this.#fail('V012', this.#of(i), 'evaluation depth exceeded ' + MAX_APPLY);
        }
        try {
            const frame = this.#root.child();
            template.node.params.forEach((p, k) => frame.bind(p.name, args[k]));
            // The constraints of the primary govern every instantiation, specialised or not.
            for (const constraint of template.node.constraints) {
                if (!this.#eval(constraint, frame).value) {
                    this.#fail('V003', this.#of(constraint), "template '" + template.name + "' constraint is not satisfied by the instantiation at "
                        + this.#t.line(i.at) + ':' + this.#t.column(i.at));
                }
            }
            const result = this.#eval(this.#selectBody(template, args, i), frame);
            held.set(argsKey, result);
            return result;
        } finally {
            this.#applyDepth--;
        }
    }

    #selectBody(template, args, node) {
        for (const spec of template.specs) {
            const matches = spec.args.every((arg, k) => {
                if (arg.kind === 'AnySpec') {
                    return true;
                }
                if (arg.kind === 'GivenSpec') {
                    return equal(this.#eval(arg.value, this.#root), args[k]);
                }
                const low = compare(this.#eval(arg.lo, this.#root), args[k]);
                const high = compare(args[k], this.#eval(arg.hi, this.#root));
                if (low === null || high === null) {
                    this.#fail('V013', this.#of(node), 'values are not of one ordered type');
                }
                return low <= 0 && high <= 0;
            });
            if (matches) {
                return spec.body;
            }
        }
        return template.node.body;
    }

    #record(lit, env) {
        const type = this.#types.typeOf(lit);
        if (type === null) {
            throw SKIP;
        }
        const byName = new Map(lit.fields.map((f) => [f.name, this.#eval(f.value, env)]));
        const ordered = (fields) => fields.map((f) => byName.get(f.name));
        switch (type.tag) {
            case 'rec':
                return V.record(type, ordered(type.fields));
            case 'sum': {
                const ctor = T.ctorOf(type, lit.target.segments[1]);
                return V.variant(type, ctor.name, ordered(ctor.fields));
            }
            case 'step':
                return V.step(type.event, byName.get('guard'));
            case 'rule': {
                const trigger = byName.get('trigger');
                this.#validateTrigger(trigger, type.events, this.#t.span(lit.at));
                return { tag: 'rule', name: null, events: type.events, trigger, guard: byName.get('guard'), verdict: byName.get('verdict'), exclusive: false, node: null };
            }
            default:
                throw SKIP;
        }
    }

    #match(m, env) {
        const subject = this.#eval(m.subject, env);
        for (const arm of m.arms) {
            const p = arm.pattern;
            let hit;
            switch (p.kind) {
                case 'WildPat': hit = true; break;
                case 'IntPat': hit = subject.tag === 'int' && subject.value === p.value; break;
                case 'RangePat': hit = subject.tag === 'int' && subject.value >= p.lo && subject.value <= p.hi; break;
                default: hit = subject.tag === 'variant' && subject.ctor === p.segments[1]; break;
            }
            if (hit && (arm.guard === null || this.#eval(arm.guard, env).value)) {
                return this.#eval(arm.body, env);
            }
        }
        return this.#fail('V013', this.#of(m), 'no match arm accepted the subject value');
    }

    // ------------------------------------------------------------------
    // Operators
    // ------------------------------------------------------------------

    #binary(b, env) {
        if (b.op === 'AND') {
            return this.#eval(b.left, env).value ? this.#eval(b.right, env) : FALSE;
        }
        if (b.op === 'OR') {
            return this.#eval(b.left, env).value ? TRUE : this.#eval(b.right, env);
        }
        if (b.op === 'MATCHES') {
            const subject = this.#eval(b.left, env);
            const source = this.#eval(b.right, env);
            // A literal pattern with such a fault was rejected by type checking; only a computed one reaches this point.
            const problem = textPattern.fault(source.value);
            if (problem !== null) {
                this.#fail('V015', this.#of(b), 'invalid text pattern: ' + problem);
            }
            const matcher = textPattern.portable(source.value);
            if (matcher === null || (matcher.dotted && subject.value.includes('\u0085'))) {
                throw SKIP;
            }
            return V.bool(matcher.regex.test(subject.value));
        }
        const l = this.#eval(b.left, env);
        const r = this.#eval(b.right, env);
        const at = this.#of(b);
        switch (b.op) {
            case 'EQ': return V.bool(equal(l, r));
            case 'NE': return V.bool(!equal(l, r));
            case 'LT':
            case 'GT':
            case 'LE':
            case 'GE': {
                const c = compare(l, r);
                if (c === null) {
                    this.#fail('V013', at, 'incomparable compile-time values');
                }
                return V.bool(b.op === 'LT' ? c < 0 : b.op === 'GT' ? c > 0 : b.op === 'LE' ? c <= 0 : c >= 0);
            }
            case 'ADD':
            case 'SUB': {
                const sign = b.op === 'ADD' ? 1n : -1n;
                if (l.tag === 'int') {
                    return this.#int(l.value + sign * r.value, at);
                }
                if (l.tag === 'real') {
                    return V.real(b.op === 'ADD' ? l.value + r.value : l.value - r.value);
                }
                const millis = l.millis + sign * r.millis;
                if (millis < 0n) {
                    this.#fail('V008', at, 'duration arithmetic produced a negative span');
                }
                return V.dur(millis);
            }
            case 'MUL': {
                if (l.tag === 'int' && r.tag === 'int') {
                    return this.#int(l.value * r.value, at);
                }
                if (l.tag === 'real') {
                    return V.real(l.value * r.value);
                }
                const span = l.tag === 'dur' ? l : r;
                const factor = l.tag === 'dur' ? r : l;
                if (factor.value < 0n) {
                    this.#fail('V008', at, 'a duration scale factor must be non-negative');
                }
                const millis = span.millis * factor.value;
                if (millis > INT_MAX) {
                    this.#fail('V006', at, 'duration overflow');
                }
                return V.dur(millis);
            }
            case 'DIV':
                if (l.tag === 'real') {
                    return V.real(l.value / r.value);
                }
                if (r.value === 0n) {
                    this.#fail('V005', at, 'division by zero');
                }
                return this.#int(l.value / r.value, at);
            case 'MOD':
                if (r.value === 0n) {
                    this.#fail('V005', at, 'division by zero');
                }
                return V.int(l.value % r.value);
            default:
                throw SKIP;
        }
    }

    #unary(u, env) {
        const v = this.#eval(u.operand, env);
        if (u.op === 'NOT') {
            return V.bool(!v.value);
        }
        return v.tag === 'int' ? this.#int(-v.value, this.#of(u)) : V.real(-v.value);
    }

    #int(value, at) {
        if (value < INT_MIN || value > INT_MAX) {
            this.#fail('V006', at, 'integer overflow');
        }
        return V.int(value);
    }

    // ------------------------------------------------------------------
    // Intrinsics
    // ------------------------------------------------------------------

    #intrinsic(name, a, node) {
        const at = this.#of(node);
        const applied = (fn, item) => this.#apply(fn, [item], node).value;
        const whole = (x, round) => {
            if (!Number.isFinite(x)) {
                this.#fail('V019', at, 'real value is not finite');
            }
            const exact = BigInt(round(x));
            return V.int(exact > INT_MAX ? INT_MAX : exact < INT_MIN ? INT_MIN : exact);
        };
        switch (name) {
            case 'concat': return V.text(a[0].value + a[1].value);
            case 'lower': return V.text(a[0].value.toLowerCase());
            case 'upper': return V.text(a[0].value.toUpperCase());
            case 'trim': return V.text(a[0].value.trim());
            case 'starts_with': return V.bool(a[0].value.startsWith(a[1].value));
            case 'ends_with': return V.bool(a[0].value.endsWith(a[1].value));
            case 'replace':
                if (a[1].value === '') {
                    // The empty text occurs before every code unit and at the end, and the compiler inserts the replacement at each of those places.
                    let out = a[2].value;
                    for (let i = 0; i < a[0].value.length; i++) {
                        out += a[0].value[i] + a[2].value;
                    }
                    return V.text(out);
                }
                return V.text(a[0].value.split(a[1].value).join(a[2].value));
            case 'substring': {
                const from = a[1].value;
                const to = a[2].value;
                const length = BigInt(a[0].value.length);
                if (from < 0n || to < from || to > length) {
                    this.#fail('V018', at, 'substring bounds [' + from + ', ' + to + ') lie outside a text of length ' + length);
                }
                return V.text(a[0].value.slice(Number(from), Number(to)));
            }
            case 'length': return V.int(BigInt(a[0].tag === 'text' ? a[0].value.length : a[0].items.length));
            case 'contains':
                return V.bool(a[0].tag === 'text' ? a[0].value.includes(a[1].value) : a[0].items.some((item) => equal(item, a[1])));
            case 'text': {
                const rendered = renderText(a[0]);
                if (rendered === null) {
                    throw SKIP;
                }
                return V.text(rendered);
            }
            case 'to_real': return V.real(Number(a[0].value));
            case 'round': return whole(a[0].value, Math.round);
            case 'floor': return whole(a[0].value, Math.floor);
            case 'ceil': return whole(a[0].value, Math.ceil);
            case 'abs':
                return a[0].tag === 'int' ? this.#int(a[0].value < 0n ? -a[0].value : a[0].value, at) : V.real(Math.abs(a[0].value));
            case 'min': return compare(a[0], a[1]) <= 0 ? a[0] : a[1];
            case 'max': return compare(a[0], a[1]) >= 0 ? a[0] : a[1];
            case 'any': return V.bool(a[0].items.some((item) => applied(a[1], item)));
            case 'all': return V.bool(a[0].items.every((item) => applied(a[1], item)));
            case 'filter': return V.list(a[0].items.filter((item) => applied(a[1], item)));
            case 'map': return V.list(a[0].items.map((item) => this.#apply(a[1], [item], node)));
            default: throw SKIP;
        }
    }

    // ------------------------------------------------------------------
    // Spans and reporting
    // ------------------------------------------------------------------

    /** Returns the span from one token to another, cut to the first token when the two lie on different lines. */
    #span(first, last) {
        return spanOf(this.#t, first, this.#t.endLine(last) === this.#t.line(first) ? last : first);
    }

    #of(node) {
        return this.#span(node.at, node.last);
    }

    #fail(code, at, message) {
        this.#diags.error(code, at, message);
        throw ABORT;
    }
}

/**
 * Evaluates a checked unit.
 *
 * @param {import('./tokens').TokenBuffer} tokens the token buffer
 * @param {Array<object>} declarations the declaration nodes of the unit
 * @param {object} resolution the name resolution of the unit
 * @param {object} types the product of type checking
 * @param {import('./diagnostics').Diagnostics} diagnostics the sink receiving evaluation diagnostics
 * @returns {{complete: boolean, layoutsKnown: boolean, constants: Map<string, object>, layouts: Array<{value: object, node: object}>, rules: Map<string, object>, expandedRules: Array<object>, automata: Map<string, Array<object>>}} whether every declaration evaluated, whether every expansion did, the constants by name, the stamped layout records with the expansion that produced each, the declared rules by name, the rules produced by expansion, and the automata as ordered rule lists
 */
function evaluate(tokens, declarations, resolution, types, diagnostics) {
    return new Evaluator(tokens, resolution, types, diagnostics).run(declarations);
}

module.exports = { evaluate, Env, V, equal, key, compare };