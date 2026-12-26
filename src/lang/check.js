'use strict';

/**
 * Type and effect checking of the ALAM definition language.
 *
 * Checking is bidirectional, as in the compiler: a type is synthesised from an expression, or an expected type is pushed into the forms that need context (lambdas, anonymous records, lists, match and select results, binding blocks). No implicit conversion exists on any path. Every position carries an effect allowance; a lambda body receives the effect of the function type it is checked against.
 *
 * The checker runs over a resolved unit and reads every name through the resolution, so it keeps no scopes of its own. It gives local symbols their types, resolves the names only types can resolve (fields of records, events, and constructors, and the composed function of a composition), and records them through the resolution.
 *
 * The parts of a declaration are checked independently: the trigger, guard, and verdict of a rule, each row of a matrix, each constraint and the body of a template. A part stops at its first fault, where the compiler stops the whole declaration; every diagnostic reported here is one the compiler reports once the faults before it are removed. A fault that name resolution already reported ends a part without a second diagnostic, and so does an expression whose type depends on a name an import may supply.
 *
 * A diagnostic starts at the position the compiler reports and extends to the end of the construct when the construct ends on the same line. Codes: E003 type mismatch; E004 unknown field; E005 missing field; E006 not constructible; E007 effect violation; E008 arity mismatch; E009 lambda without an expected function type; E010 invalid match subject; E011 non-exhaustive match; E012 unreachable arm; E013 pattern incompatible with subject; E015 unknown member; E016 invalid composition; E017 invalid template use; E018 specialisation arity mismatch; E019 operator operand type; E023 invalid expansion; E032 type without equality; E033 untyped empty list; E035 constructor requires arguments; E036 name is not a value; E037 expression is not callable; E041 intrinsic operand type; E042 range specialisation over an unordered parameter type; E043 invalid literal text pattern; A002 expression nesting beyond the analyzer bound. A002 belongs to the analyzer alone and is a warning: the part is left unchecked. Of the faults of a literal text pattern only those every pattern dialect rejects are reported, as {@link module:lang/pattern} finds them; the dialect of the server decides the rest.
 *
 * The module does not depend on the editor API.
 */

const builtins = require('./builtins');
const { spanOf } = require('./locate');
const textPattern = require('./pattern');
const T = require('./types');

/** Control-flow sentinel of an abandoned part; carries no message and no trace. */
const FAIL = Object.freeze({ fail: true });

/** Deepest admitted nesting of checked expressions. The bound keeps the recursion of the checker inside the stack whatever the shape of the tree. */
const MAX_DEPTH = 500;

const { PURE, QUERY } = T.Effect;

const VERDICT_TEMPLATE = T.func([builtins.ANY_EVENT], builtins.SANCTION, PURE);
const GUARD_TEMPLATE = T.func([builtins.ANY_EVENT], T.BOOL, QUERY);

function templateType(kind) {
    return kind === 'VERDICT' ? VERDICT_TEMPLATE : GUARD_TEMPLATE;
}

function guardType(events) {
    return T.func([...events], T.BOOL, QUERY);
}

function verdictType(events) {
    return T.func([...events], builtins.SANCTION, PURE);
}

function isPrim(type, name) {
    return type.tag === 'prim' && type.name === name;
}

function numeric(type) {
    return isPrim(type, 'Int') || isPrim(type, 'Real');
}

function ordered(type) {
    return numeric(type) || isPrim(type, 'Duration');
}

function equalityComparable(type) {
    return type.tag === 'sum' || (type.tag === 'prim' && type.name !== 'Account');
}

/** Mutable state of one check. Single-use. */
class Checker {

    #t;
    #res;
    #diags;
    #typeOf = new Map();
    #fieldSymbols = new Map();
    #touched = new Set();
    #hints = [];
    #complete = true;
    #depth = 0;

    constructor(tokens, resolution, diagnostics) {
        this.#t = tokens;
        this.#res = resolution;
        this.#diags = diagnostics;
    }

    run(declarations) {
        // The fields of a schema are defined by its declaration, so their symbols exist before any use is met.
        for (const symbol of this.#res.globals) {
            if (symbol.kind !== 'schema') {
                continue;
            }
            if (symbol.node === null) {
                // A schema of an imported source has no declaration here; its fields are defined where the schema is.
                for (const f of symbol.type.fields) {
                    this.#field('rec', symbol.name, f).origin = symbol.origin;
                }
                continue;
            }
            symbol.node.fields.forEach((f, i) => {
                const field = this.#field('rec', symbol.name, symbol.type.fields[i]);
                field.nameAt = f.nameAt;
                field.node = f;
                this.#attach(f.nameAt, field);
            });
        }
        for (const declaration of declarations) {
            this.#declare(declaration);
        }
        for (const symbol of this.#touched) {
            symbol.refs.sort((a, b) => a - b);
        }
        const typeOf = this.#typeOf;
        return Object.freeze({
            complete: this.#complete,
            hints: Object.freeze(this.#hints),
            typeOf: (node) => typeOf.get(node) ?? null,
        });
    }

    // ------------------------------------------------------------------
    // Declarations
    // ------------------------------------------------------------------

    #declare(d) {
        switch (d.kind) {
            case 'Const': {
                const symbol = this.#defined(d, 'constant');
                if (symbol !== null) {
                    this.#part(() => this.#check(d.init, symbol.type, PURE));
                }
                return;
            }
            case 'Matrix': {
                const symbol = this.#defined(d, 'matrix');
                if (symbol !== null) {
                    this.#matrix(d, symbol.rowType);
                }
                return;
            }
            case 'Transform': {
                const symbol = this.#defined(d, 'transform');
                if (symbol !== null) {
                    this.#part(() => this.#check(d.body, symbol.type, PURE));
                }
                return;
            }
            case 'Expand':
                this.#part(() => this.#expand(d));
                return;
            case 'Template': {
                const symbol = this.#defined(d, 'template');
                if (symbol !== null) {
                    for (const constraint of d.constraints) {
                        this.#part(() => this.#check(constraint, T.BOOL, PURE));
                    }
                    this.#part(() => this.#check(d.body, templateType(d.templateKind), PURE));
                }
                return;
            }
            case 'TemplateSpec':
                this.#templateSpec(d);
                return;
            case 'Rule': {
                const symbol = this.#defined(d, 'rule');
                if (symbol !== null) {
                    this.#part(() => this.#check(d.trigger, builtins.TRIGGER, PURE));
                    this.#part(() => this.#check(d.guard, guardType(symbol.events), PURE));
                    this.#part(() => this.#check(d.verdict, verdictType(symbol.events), PURE));
                }
                return;
            }
            default:
                // Imports, schemas, and automata hold no expression.
                return;
        }
    }

    /** Returns the symbol a declaration defined, or null when its header failed and name resolution left it undefined. */
    #defined(d, kind) {
        const symbol = this.#res.symbolAt(d.nameAt);
        if (symbol !== null && symbol.node === d && symbol.kind === kind) {
            return symbol;
        }
        this.#complete = false;
        return null;
    }

    /** Runs one independently checked part of a declaration; a fault ends the part. */
    #part(run) {
        this.#depth = 0;
        try {
            run();
        } catch (error) {
            if (error !== FAIL) {
                throw error;
            }
            this.#complete = false;
        }
    }

    #matrix(d, row) {
        if (row.tag !== 'rec') {
            // The row schema may be declared by an import; its fields are not known here.
            this.#complete = false;
            return;
        }
        for (const r of d.rows) {
            if (r.cells.length !== row.fields.length) {
                this.#diags.error('E008', this.#span(r.first, r.last), 'row has ' + r.cells.length + " cell(s); schema '" + row.name
                    + "' declares " + row.fields.length + ' field(s)');
                this.#complete = false;
                continue;
            }
            this.#part(() => r.cells.forEach((cell, i) => {
                this.#hints.push(Object.freeze({ kind: 'parameter', at: cell.first, text: row.fields[i].name }));
                this.#check(cell, row.fields[i].type, PURE);
            }));
        }
    }

    #expand(d) {
        const call = d.application;
        if (call.kind !== 'Call' || call.args.length !== 1) {
            this.#fail('E023', this.#t.span(d.first), "'expand' requires a single-argument transform application");
        }
        const callee = this.#infer(call.callee, PURE);
        if (callee.tag !== 'func' || callee.params.length !== 1 || callee.effect !== PURE) {
            this.#fail('E023', this.#of(call.callee), 'expansion target must be a pure single-parameter transform, not ' + T.show(callee));
        }
        const produced = callee.result;
        if (!T.same(produced, builtins.LAYOUT) && produced.tag !== 'rule') {
            this.#fail('E023', this.#of(call.callee), 'expansion must produce Layout or Rule values, not ' + T.show(produced));
        }
        this.#check(call.args[0], T.list(callee.params[0]), PURE);
        this.#typeOf.set(call, produced);
    }

    #templateSpec(d) {
        const primary = this.#res.symbolAt(d.nameAt);
        if (primary === null || primary.kind !== 'template' || !primary.specs.includes(d)) {
            this.#complete = false;
            return;
        }
        let headerHolds = false;
        this.#part(() => {
            const header = this.#span(d.first, d.nameAt);
            if (primary.templateKind !== d.templateKind) {
                this.#fail('E017', header, "specialisation kind does not match template '" + d.name + "'");
            }
            if (d.args.length !== primary.params.length) {
                this.#fail('E018', header, 'specialisation supplies ' + d.args.length + ' argument(s); template declares ' + primary.params.length);
            }
            headerHolds = true;
        });
        if (!headerHolds) {
            return;
        }
        d.args.forEach((arg, i) => this.#part(() => {
            const type = primary.params[i].type;
            if (arg.kind === 'GivenSpec') {
                this.#check(arg.value, type, PURE);
            } else if (arg.kind === 'RangeSpec') {
                this.#known(type);
                if (!ordered(type)) {
                    this.#fail('E042', this.#span(arg.lo.at, arg.hi.last),
                        'a range specialisation requires an ordered parameter type (Int, Real, Duration), not ' + T.show(type));
                }
                this.#check(arg.lo, type, PURE);
                this.#check(arg.hi, type, PURE);
            }
        }));
        this.#part(() => this.#check(d.body, templateType(d.templateKind), PURE));
    }

    // ------------------------------------------------------------------
    // Bidirectional checking
    // ------------------------------------------------------------------

    /** Checks an expression against an expected type under an effect allowance. */
    #check(e, expected, allowed) {
        this.#known(expected);
        try {
            this.#enter(e);
            this.#checkInner(e, expected, allowed);
        } finally {
            this.#depth--;
        }
    }

    #checkInner(e, expected, allowed) {
        switch (e.kind) {
            case 'Lambda':
                if (expected.tag !== 'func') {
                    this.#fail('E003', this.#of(e), 'a lambda cannot produce ' + T.show(expected));
                }
                this.#bindLambda(e, expected.params);
                // The body receives exactly the effect the function type grants.
                this.#check(e.body, expected.result, expected.effect);
                this.#typeOf.set(e, expected);
                return;
            case 'ListLit':
                if (expected.tag !== 'list') {
                    this.#fail('E003', this.#of(e), 'a list literal cannot produce ' + T.show(expected));
                }
                for (const item of e.items) {
                    this.#check(item, expected.elem, allowed);
                }
                this.#typeOf.set(e, expected);
                return;
            case 'Match':
                this.#match(e, expected, allowed);
                this.#typeOf.set(e, expected);
                return;
            case 'Select':
                for (const branch of e.branches) {
                    this.#check(branch.cond, T.BOOL, allowed);
                    this.#check(branch.body, expected, allowed);
                }
                this.#check(e.otherwise, expected, allowed);
                this.#typeOf.set(e, expected);
                return;
            case 'Where':
                this.#bind(e, allowed);
                this.#check(e.body, expected, allowed);
                this.#typeOf.set(e, expected);
                return;
            default:
                break;
        }
        if (e.kind === 'RecordLit' && e.target === null) {
            if (expected.tag !== 'rec') {
                this.#fail('E006', this.#t.span(e.at), 'an anonymous record literal cannot produce ' + T.show(expected));
            }
            this.#typeOf.set(e, expected);
            this.#fieldsOf(e, 'rec', expected.name, expected.fields, allowed);
            return;
        }
        const actual = this.#infer(e, allowed);
        if (!T.assignable(actual, expected)) {
            this.#fail('E003', this.#of(e), 'expected ' + T.show(expected) + ' but the expression has type ' + T.show(actual));
        }
    }

    /** Synthesises the type of an expression under an effect allowance. */
    #infer(e, allowed) {
        try {
            this.#enter(e);
            const type = this.#inferInner(e, allowed);
            this.#known(type);
            this.#typeOf.set(e, type);
            return type;
        } finally {
            this.#depth--;
        }
    }

    #inferInner(e, allowed) {
        switch (e.kind) {
            case 'IntLit': return T.INT;
            case 'RealLit': return T.REAL;
            case 'BoolLit': return T.BOOL;
            case 'DurLit': return T.DURATION;
            case 'TextLit': return T.TEXT;
            case 'RuleLit': return T.RULE;
            case 'NameRef': return this.#name(e);
            case 'PathRef': return this.#path(e);
            case 'Member': return this.#member(e, allowed);
            case 'Call': return this.#call(e, allowed);
            case 'Instantiate': return this.#instantiate(e);
            case 'RecordLit': return this.#record(e, allowed);
            case 'ListLit': return this.#list(e, allowed);
            case 'Match': return this.#match(e, null, allowed);
            case 'Select': return this.#select(e, allowed);
            case 'Where':
                this.#bind(e, allowed);
                return this.#infer(e.body, allowed);
            case 'Binary': return this.#binary(e, allowed);
            case 'Unary': return this.#unary(e, allowed);
            case 'With': return this.#with(e, allowed);
            case 'Lambda':
                return this.#fail('E009', this.#of(e), 'a lambda requires an expected function type from its position');
            default:
                throw FAIL;
        }
    }

    #name(n) {
        const symbol = this.#res.symbolAt(n.at);
        if (symbol === null) {
            // Unknown to name resolution, which reported it unless an import may supply it.
            throw FAIL;
        }
        switch (symbol.kind) {
            case 'parameter':
            case 'binding':
            case 'template-parameter':
            case 'constant':
            case 'transform':
                if (!symbol.type) {
                    throw FAIL;
                }
                return symbol.type;
            case 'matrix':
                return T.list(symbol.rowType);
            case 'function':
                return symbol.subject;
            case 'template':
                return this.#fail('E017', this.#of(n), "template '" + n.name + "' must be instantiated with '<...>' arguments");
            case 'intrinsic':
                return this.#fail('E036', this.#of(n), "intrinsic '" + n.name + "' is not a value and must be applied to arguments");
            case 'schema':
            case 'rule':
            case 'automaton':
                return this.#fail('E036', this.#of(n), "'" + n.name + "' does not denote a value");
            default:
                throw FAIL;
        }
    }

    #path(p) {
        const symbol = p.segments.length === 2 ? this.#res.symbolAt(p.segmentAts[1]) : null;
        if (symbol === null) {
            throw FAIL;
        }
        if (symbol.kind === 'guard') {
            return builtins.ALWAYS_GUARD;
        }
        if (symbol.kind !== 'constructor') {
            throw FAIL;
        }
        const { sum, ctor } = symbol.subject;
        if (ctor.fields.length > 0) {
            this.#fail('E035', this.#of(p), "constructor '" + sum.name + '::' + ctor.name + "' requires arguments");
        }
        return sum;
    }

    #member(m, allowed) {
        const receiver = this.#infer(m.receiver, allowed);
        const at = this.#span(m.at, m.nameAt);
        if (receiver.tag === 'rec' || receiver.tag === 'event') {
            const field = receiver.fields.find((f) => f.name === m.name);
            if (field === undefined) {
                this.#fail('E015', at, (receiver.tag === 'rec' ? 'record ' : 'event ') + receiver.name + " has no field '" + m.name + "'");
            }
            this.#attach(m.nameAt, this.#field(receiver.tag, receiver.name, field));
            return field.type;
        }
        if (receiver.tag === 'func' && receiver.params.length === 1 && receiver.effect === PURE) {
            // Composition: the member names a pure single-parameter function whose result feeds the parameter of the receiver. Only a transform declared before this point is such a function.
            const inner = this.#res.globals.find((g) => g.name === m.name && g.nameAt < m.nameAt);
            if (inner === undefined || inner.kind !== 'transform') {
                this.#fail('E016', at, "'" + m.name + "' does not name a pure single-parameter function for composition");
            }
            this.#known(inner.type);
            if (!T.assignable(inner.type.result, receiver.params[0])) {
                this.#fail('E016', at, "composition mismatch: '" + m.name + "' produces " + T.show(inner.type.result)
                    + ' but the receiver consumes ' + T.show(receiver.params[0]));
            }
            this.#attach(m.nameAt, inner);
            return T.func(inner.type.params, receiver.result, PURE);
        }
        return this.#fail('E015', at, 'type ' + T.show(receiver) + ' has no members');
    }

    #call(c, allowed) {
        const callee = c.callee;
        if (callee.kind === 'NameRef') {
            const symbol = this.#res.symbolAt(callee.at);
            if (symbol !== null && symbol.kind === 'intrinsic') {
                return this.#intrinsic(symbol.name, c, allowed);
            }
        }
        // Positional construction of a sum variant with fields.
        if (callee.kind === 'PathRef' && callee.segments.length === 2) {
            const symbol = this.#res.symbolAt(callee.segmentAts[1]);
            if (symbol !== null && symbol.kind === 'constructor' && symbol.subject.ctor.fields.length > 0) {
                const { sum, ctor } = symbol.subject;
                this.#typeOf.set(callee, sum);
                if (c.args.length !== ctor.fields.length) {
                    this.#fail('E008', this.#of(c), "constructor '" + sum.name + '::' + ctor.name + "' takes " + ctor.fields.length
                        + ' argument(s), got ' + c.args.length);
                }
                c.args.forEach((arg, i) => this.#check(arg, ctor.fields[i].type, allowed));
                return sum;
            }
        }
        const type = this.#infer(callee, allowed);
        if (type.tag !== 'func') {
            this.#fail('E037', this.#of(c), 'type ' + T.show(type) + ' is not callable');
        }
        if (!T.permits(allowed, type.effect)) {
            this.#fail('E007', this.#of(c), 'a query-capable function cannot be called in a pure position');
        }
        if (c.args.length !== type.params.length) {
            this.#fail('E008', this.#of(c), 'call supplies ' + c.args.length + ' argument(s); the function takes ' + type.params.length);
        }
        c.args.forEach((arg, i) => this.#check(arg, type.params[i], allowed));
        return type.result;
    }

    // ------------------------------------------------------------------
    // Intrinsics
    // ------------------------------------------------------------------

    #intrinsic(name, c, allowed) {
        const a = c.args;
        const arity = (expected) => {
            if (a.length !== expected) {
                this.#fail('E008', this.#of(c), name + '() takes ' + expected + ' argument(s), got ' + a.length);
            }
        };
        const operand = (message) => this.#fail('E041', this.#of(c), message);
        const listOf = (e) => {
            const type = this.#infer(e, allowed);
            return type.tag === 'list' ? type : operand(name + '() requires a list, not ' + T.show(type));
        };
        const all = (...types) => {
            arity(types.length);
            types.forEach((type, i) => this.#check(a[i], type, allowed));
        };
        switch (name) {
            case 'concat':
                all(T.TEXT, T.TEXT);
                return T.TEXT;
            case 'lower':
            case 'upper':
            case 'trim':
                all(T.TEXT);
                return T.TEXT;
            case 'starts_with':
            case 'ends_with':
                all(T.TEXT, T.TEXT);
                return T.BOOL;
            case 'replace':
                all(T.TEXT, T.TEXT, T.TEXT);
                return T.TEXT;
            case 'substring':
                all(T.TEXT, T.INT, T.INT);
                return T.TEXT;
            case 'to_real':
                all(T.INT);
                return T.REAL;
            case 'round':
            case 'floor':
            case 'ceil':
                all(T.REAL);
                return T.INT;
            case 'text': {
                arity(1);
                const type = this.#infer(a[0], allowed);
                return type.tag === 'prim' || type.tag === 'sum' ? T.TEXT : operand('text() is not defined on ' + T.show(type));
            }
            case 'abs': {
                arity(1);
                const type = this.#infer(a[0], allowed);
                return numeric(type) ? type : operand('abs() is defined on Int and Real, not ' + T.show(type));
            }
            case 'min':
            case 'max': {
                arity(2);
                const type = this.#infer(a[0], allowed);
                if (!ordered(type)) {
                    return operand(name + '() requires an ordered type, not ' + T.show(type));
                }
                this.#check(a[1], type, allowed);
                return type;
            }
            case 'length': {
                arity(1);
                const type = this.#infer(a[0], allowed);
                return isPrim(type, 'Text') || type.tag === 'list' ? T.INT : operand('length() is defined on Text and lists, not ' + T.show(type));
            }
            case 'contains': {
                arity(2);
                const type = this.#infer(a[0], allowed);
                if (isPrim(type, 'Text')) {
                    this.#check(a[1], T.TEXT, allowed);
                    return T.BOOL;
                }
                if (type.tag !== 'list') {
                    return operand('contains() is defined on Text and lists, not ' + T.show(type));
                }
                if (!equalityComparable(type.elem)) {
                    return operand('elements of ' + T.show(type) + ' do not support equality');
                }
                this.#check(a[1], type.elem, allowed);
                return T.BOOL;
            }
            case 'any':
            case 'all':
            case 'filter': {
                arity(2);
                const type = listOf(a[0]);
                // The predicate is granted the allowance of the position the intrinsic stands in.
                this.#check(a[1], T.func([type.elem], T.BOOL, allowed), allowed);
                return name === 'filter' ? type : T.BOOL;
            }
            case 'map': {
                arity(2);
                const type = listOf(a[0]);
                const mapper = a[1];
                if (mapper.kind === 'Lambda') {
                    // The result type of the lambda is not determined by context and is synthesised from its body.
                    this.#bindLambda(mapper, [type.elem]);
                    const result = this.#infer(mapper.body, allowed);
                    this.#typeOf.set(mapper, T.func([type.elem], result, allowed));
                    return T.list(result);
                }
                const fn = this.#infer(mapper, allowed);
                if (fn.tag !== 'func' || fn.params.length !== 1 || !T.assignable(type.elem, fn.params[0]) || !T.permits(allowed, fn.effect)) {
                    return operand('map() requires a single-parameter function over ' + T.show(type.elem) + ', not ' + T.show(fn));
                }
                return T.list(fn.result);
            }
            default:
                throw FAIL;
        }
    }

    // ------------------------------------------------------------------
    // Instantiation and constructions
    // ------------------------------------------------------------------

    #instantiate(i) {
        const target = i.target;
        if (target.kind !== 'NameRef') {
            this.#fail('E017', this.#of(i), 'only a named template may be instantiated');
        }
        if (target.name === 'Step' || target.name === 'Rule') {
            this.#fail('E006', this.#of(i), "'" + target.name + "<...>' is valid only as a record construction target");
        }
        const template = this.#res.symbolAt(target.at);
        if (template === null || template.kind !== 'template') {
            throw FAIL;
        }
        if (i.args.length !== template.params.length) {
            this.#fail('E008', this.#of(i), "template '" + template.name + "' takes " + template.params.length + ' argument(s), got ' + i.args.length);
        }
        // Instantiation arguments are compile-time values whatever the position of the instantiation.
        i.args.forEach((arg, k) => this.#check(arg, template.params[k].type, PURE));
        return templateType(template.templateKind);
    }

    #record(lit, allowed) {
        const brace = this.#t.span(lit.at);
        const target = lit.target;
        if (target === null) {
            this.#fail('E006', brace, 'an anonymous record literal requires an expected record type');
        }
        if (target.kind === 'NameRef') {
            const symbol = this.#res.symbolAt(target.at);
            const rec = symbol === null ? null : symbol.kind === 'record' ? symbol.subject : symbol.kind === 'schema' ? symbol.type : null;
            if (rec !== null) {
                this.#fieldsOf(lit, 'rec', rec.name, rec.fields, allowed);
                return rec;
            }
        }
        if (target.kind === 'PathRef' && target.segments.length === 2) {
            const symbol = this.#res.symbolAt(target.segmentAts[1]);
            if (symbol !== null && symbol.kind === 'constructor') {
                const { sum, ctor } = symbol.subject;
                this.#fieldsOf(lit, 'ctor', sum.name + '::' + ctor.name, ctor.fields, allowed);
                return sum;
            }
        }
        if (target.kind === 'Instantiate' && target.target.kind === 'NameRef') {
            const head = target.target.name;
            if (head === 'Step' && target.args.length === 1 && target.args[0].kind === 'NameRef') {
                const event = builtins.event(target.args[0].name);
                if (event !== null) {
                    const type = T.step(event);
                    this.#fieldsOf(lit, 'step', T.show(type), [T.field('guard', guardType([event]))], allowed);
                    return type;
                }
            }
            if (head === 'Rule' && target.args.length > 0) {
                const events = target.args.map((arg) => (arg.kind === 'NameRef' ? builtins.event(arg.name) : null));
                if (events.includes(null)) {
                    // Reported by name resolution.
                    throw FAIL;
                }
                const type = T.ruleShape(events);
                this.#fieldsOf(lit, 'rule', T.show(type), [
                    T.field('trigger', builtins.TRIGGER), T.field('guard', guardType(events)), T.field('verdict', verdictType(events)),
                ], allowed);
                return type;
            }
        }
        return this.#fail('E006', brace, 'the expression does not name a constructible type');
    }

    /** Checks the initializers of a construction against the fields it must supply, all of which are mandatory. */
    #fieldsOf(lit, tag, owner, fields, allowed) {
        const supplied = new Set();
        for (const f of lit.fields) {
            supplied.add(f.name);
            const declared = fields.find((candidate) => candidate.name === f.name);
            if (declared === undefined) {
                this.#fail('E004', this.#span(f.first, f.nameAt), "unknown field '." + f.name + "'");
            }
            this.#attach(f.nameAt, this.#field(tag, owner, declared));
            this.#check(f.value, declared.type, allowed);
        }
        const missing = fields.filter((candidate) => !supplied.has(candidate.name)).map((candidate) => '.' + candidate.name);
        if (missing.length > 0) {
            this.#fail('E005', this.#t.span(lit.at), 'construction is missing mandatory field(s): ' + missing.join(', '));
        }
    }

    #list(list, allowed) {
        if (list.items.length === 0) {
            this.#fail('E033', this.#of(list), 'an empty list literal requires an expected element type');
        }
        const elem = this.#infer(list.items[0], allowed);
        for (let i = 1; i < list.items.length; i++) {
            this.#check(list.items[i], elem, allowed);
        }
        return T.list(elem);
    }

    #with(w, allowed) {
        const base = this.#infer(w.base, allowed);
        if (base.tag !== 'rec') {
            this.#fail('E003', this.#t.span(w.at), "'with' requires a record value, not " + T.show(base));
        }
        for (const f of w.fields) {
            const declared = base.fields.find((candidate) => candidate.name === f.name);
            if (declared === undefined) {
                this.#fail('E004', this.#span(f.first, f.nameAt), 'record ' + base.name + " has no field '." + f.name + "'");
            }
            this.#attach(f.nameAt, this.#field('rec', base.name, declared));
            this.#check(f.value, declared.type, allowed);
        }
        return base;
    }

    // ------------------------------------------------------------------
    // Lambdas and bindings
    // ------------------------------------------------------------------

    /** Gives the parameters of a lambda their types. */
    #bindLambda(lam, params) {
        if (lam.params.length !== params.length) {
            this.#fail('E008', this.#of(lam), 'lambda declares ' + lam.params.length + ' parameter(s); the position expects ' + params.length);
        }
        if (new Set(lam.params).size !== lam.params.length) {
            // A duplicate parameter is reported by name resolution.
            throw FAIL;
        }
        lam.paramAts.forEach((at, i) => {
            const symbol = this.#res.symbolAt(at);
            if (symbol === null) {
                throw FAIL;
            }
            symbol.type = params[i];
            this.#hints.push(Object.freeze({ kind: 'type', at, text: T.show(params[i]) }));
        });
    }

    /** Gives the bindings of a binding block their types, in order: each value may read the bindings before it. */
    #bind(w, allowed) {
        const seen = new Set();
        for (const b of w.bindings) {
            if (seen.has(b.name)) {
                // A duplicate binding is reported by name resolution.
                throw FAIL;
            }
            seen.add(b.name);
            const type = this.#infer(b.value, allowed);
            const symbol = this.#res.symbolAt(b.nameAt);
            if (symbol === null) {
                throw FAIL;
            }
            symbol.type = type;
            this.#hints.push(Object.freeze({ kind: 'type', at: b.nameAt, text: T.show(type) }));
        }
    }

    // ------------------------------------------------------------------
    // Select and match
    // ------------------------------------------------------------------

    #select(s, allowed) {
        let result = null;
        for (const branch of s.branches) {
            this.#check(branch.cond, T.BOOL, allowed);
            if (result === null) {
                result = this.#infer(branch.body, allowed);
            } else {
                this.#check(branch.body, result, allowed);
            }
        }
        if (result === null) {
            return this.#infer(s.otherwise, allowed);
        }
        this.#check(s.otherwise, result, allowed);
        return result;
    }

    /** Checks a match. With an expected type every arm body is checked against it; without one the first body decides the type of the rest. */
    #match(m, expected, allowed) {
        const subject = this.#infer(m.subject, allowed);
        this.#patterns(m, subject);
        let result = expected;
        for (const arm of m.arms) {
            if (arm.guard !== null) {
                this.#check(arm.guard, T.BOOL, allowed);
            }
            if (result === null) {
                result = this.#infer(arm.body, allowed);
            } else {
                this.#check(arm.body, result, allowed);
            }
        }
        return result;
    }

    /** Enforces totality and reachability of the arms of a match over its subject type. */
    #patterns(m, subject) {
        const overInt = isPrim(subject, 'Int');
        const overSum = subject.tag === 'sum' ? subject : null;
        const head = this.#t.span(m.first);
        if (!overInt && overSum === null) {
            this.#fail('E010', head, 'match subjects must be Int or an enumerated sum type, not ' + T.show(subject));
        }
        if (m.arms.length === 0) {
            this.#fail('E011', head, 'a match requires at least one arm');
        }
        let wildcard = false;
        const ints = new Set();
        const ctors = new Set();
        for (const arm of m.arms) {
            const p = arm.pattern;
            const at = this.#span(p.first, p.last);
            if (wildcard) {
                this.#fail('E012', at, 'arm is unreachable: it follows an unguarded wildcard arm');
            }
            // A guarded arm may fail its guard and so never covers its pattern.
            const covers = arm.guard === null;
            switch (p.kind) {
                case 'WildPat':
                    wildcard = covers;
                    break;
                case 'IntPat':
                    if (!overInt) {
                        this.#fail('E013', at, 'an integer pattern requires an Int subject');
                    }
                    if (ints.has(p.value)) {
                        this.#fail('E012', at, 'arm is unreachable: integer ' + p.value + ' is already covered');
                    }
                    if (covers) {
                        ints.add(p.value);
                    }
                    break;
                case 'RangePat':
                    if (!overInt) {
                        this.#fail('E013', at, 'an integer pattern requires an Int subject');
                    }
                    if (p.lo > p.hi) {
                        this.#fail('E013', at, 'range bounds are inverted: ' + p.lo + ' > ' + p.hi);
                    }
                    break;
                case 'PathPat': {
                    if (overSum === null || p.segments.length !== 2 || p.segments[0] !== overSum.name) {
                        this.#fail('E013', at, 'pattern is incompatible with subject type ' + T.show(subject));
                    }
                    const ctor = T.ctorOf(overSum, p.segments[1]);
                    if (ctor === null || ctor.fields.length > 0) {
                        this.#fail('E013', at, 'pattern must name a nullary constructor of ' + overSum.name);
                    }
                    if (ctors.has(ctor.name)) {
                        this.#fail('E012', at, 'arm is unreachable: constructor ' + overSum.name + '::' + ctor.name + ' is already covered');
                    }
                    if (covers) {
                        ctors.add(ctor.name);
                    }
                    break;
                }
                default:
                    throw FAIL;
            }
        }
        if (wildcard) {
            return;
        }
        if (overInt) {
            this.#fail('E011', head, 'a match over Int requires an unguarded wildcard arm');
        }
        if (overSum.ctors.some((ctor) => ctor.fields.length > 0 || !ctors.has(ctor.name))) {
            this.#fail('E011', head, 'match over ' + overSum.name
                + ' is not exhaustive; add an unguarded wildcard arm or cover every nullary constructor with an unguarded arm');
        }
    }

    // ------------------------------------------------------------------
    // Operators
    // ------------------------------------------------------------------

    #binary(b, allowed) {
        switch (b.op) {
            case 'AND':
            case 'OR':
                this.#check(b.left, T.BOOL, allowed);
                this.#check(b.right, T.BOOL, allowed);
                return T.BOOL;
            case 'MATCHES':
                this.#check(b.left, T.TEXT, allowed);
                this.#check(b.right, T.TEXT, allowed);
                if (b.right.kind === 'TextLit') {
                    const problem = textPattern.fault(b.right.value);
                    if (problem !== null) {
                        this.#fail('E043', this.#t.span(b.right.at), 'invalid text pattern: ' + problem);
                    }
                }
                return T.BOOL;
            case 'MOD':
                this.#check(b.left, T.INT, allowed);
                this.#check(b.right, T.INT, allowed);
                return T.INT;
            default:
                break;
        }
        const left = this.#infer(b.left, allowed);
        const right = this.#infer(b.right, allowed);
        const same = T.same(left, right);
        const between = T.show(left) + ' and ' + T.show(right);
        switch (b.op) {
            case 'EQ':
            case 'NE':
                return same && equalityComparable(left) ? T.BOOL : this.#fail('E032', this.#of(b), 'equality is not defined between ' + between);
            case 'LT':
            case 'GT':
            case 'LE':
            case 'GE':
                return same && ordered(left) ? T.BOOL : this.#fail('E019', this.#of(b), 'ordering is not defined between ' + between);
            case 'ADD':
            case 'SUB':
                return same && ordered(left) ? left : this.#fail('E019', this.#of(b), 'the operator is not defined between ' + between);
            case 'MUL':
                // A duration scales by an integer on either side; no other mixed product exists.
                if ((isPrim(left, 'Duration') && isPrim(right, 'Int')) || (isPrim(left, 'Int') && isPrim(right, 'Duration'))) {
                    return T.DURATION;
                }
                return same && numeric(left) ? left : this.#fail('E019', this.#of(b), "'*' is not defined between " + between);
            case 'DIV':
                return same && numeric(left) ? left : this.#fail('E019', this.#of(b), "'/' is not defined between " + between);
            default:
                throw FAIL;
        }
    }

    #unary(u, allowed) {
        if (u.op === 'NOT') {
            this.#check(u.operand, T.BOOL, allowed);
            return T.BOOL;
        }
        const type = this.#infer(u.operand, allowed);
        return numeric(type) ? type : this.#fail('E019', this.#of(u), 'negation is not defined on ' + T.show(type));
    }

    // ------------------------------------------------------------------
    // Symbols, spans, and reporting
    // ------------------------------------------------------------------

    /** Returns the symbol of a field of a record, an event, a constructor, or a construction head, one per owner and name. */
    #field(tag, owner, field) {
        const key = tag + ':' + owner + '.' + field.name;
        let symbol = this.#fieldSymbols.get(key);
        if (symbol === undefined) {
            symbol = { kind: 'field', name: field.name, nameAt: -1, node: null, refs: [], owner, type: field.type };
            this.#fieldSymbols.set(key, symbol);
        }
        return symbol;
    }

    #attach(at, symbol) {
        if (this.#res.symbolAt(at) === null) {
            this.#res.attach(at, symbol);
            this.#touched.add(symbol);
        }
    }

    /** Ends the part without a diagnostic when a type depends on a name an import may supply. */
    #known(type) {
        if (T.hasUnknown(type)) {
            throw FAIL;
        }
    }

    #enter(e) {
        if (++this.#depth > MAX_DEPTH) {
            this.#diags.warning('A002', this.#of(e), 'expression nesting exceeds ' + MAX_DEPTH + ' levels; the construct is not type-checked');
            throw FAIL;
        }
    }

    /** Returns the span from one token to another, cut to the first token when the two lie on different lines. */
    #span(first, last) {
        return spanOf(this.#t, first, this.#t.endLine(last) === this.#t.line(first) ? last : first);
    }

    /** Returns the span of a node from the token the compiler attributes it to. */
    #of(node) {
        return this.#span(node.at, node.last);
    }

    #fail(code, at, message) {
        this.#diags.error(code, at, message);
        throw FAIL;
    }
}

/**
 * Checks the types and effects of one resolved compilation unit.
 *
 * @param {import('./tokens').TokenBuffer} tokens the token buffer
 * @param {Array<object>} declarations the declaration nodes of the unit
 * @param {object} resolution the name resolution of the unit; local symbols receive their types and field occurrences are attached to it
 * @param {import('./diagnostics').Diagnostics} diagnostics the sink receiving type diagnostics
 * @returns {{complete: boolean, hints: ReadonlyArray<object>, typeOf: function(object): (object|null)}} whether every part of every declaration was checked to its end, the annotations an editor may show ('type' after the token of a local name, 'parameter' before the first token of a matrix cell), and the lookup from an expression node to its type
 */
function check(tokens, declarations, resolution, diagnostics) {
    return new Checker(tokens, resolution, diagnostics).run(declarations);
}

module.exports = { check, MAX_DEPTH };