'use strict';

/**
 * Name resolution of the ALAM definition language.
 *
 * Declarations are processed in source order under the declaration-before-use discipline of the compiler: a name is visible from its declaration onward and all top-level declarations share one namespace. The header of a declaration is resolved exactly as the compiler resolves it, stopping at its first fault, and a declaration whose header fails does not define its name. Bodies are resolved in full: every unknown name of a body is reported, where the compiler stops at the first fault of a declaration.
 *
 * A symbol is a plain object with 'kind', 'name', 'nameAt' (the token of its definition, or -1 for a built-in), 'node' (its defining node, or null), and 'refs', the ascending token indices of every occurrence, the definition included. Built-in names resolve to symbols as well, one per name and unit, so occurrences of a built-in can be listed.
 *
 * An import makes the declarations of the imported source, and of the sources it imports, visible from the import onward; automata are not imported, and a source reached along several imports is taken once. The imported sources are analysed by the caller and arrive as link records. A symbol of an imported declaration stands for it in this unit: it has no token here ('nameAt' is -1) and carries 'origin', the path, file, and span of its definition. When the imports of a unit are not all linked without fault, the unit cannot decide by itself whether a name is unknown: an unresolved name, type, template, rule, or parent is then left unresolved without a diagnostic, while paths and event names address the closed built-in world and are reported regardless.
 *
 * Member names are resolved only where the member is a composition of transforms, which is decidable from names alone; field access needs the type of its receiver and is left to the type checker, which records what it resolves through 'attach'.
 *
 * Codes: E001 unknown name, path, template, or parent; E002 unknown or misapplied type; E014 duplicate definition; E022 invalid automaton item; E025 unknown event; E028 inadmissible template parameter type; I001 import does not resolve; I002 import cycle; I003 inadmissible import path; W005 automaton of an imported source is not armed; A003 imported source has errors. A003 belongs to the analyzer alone: the faults of an imported source are reported in that source, and the import carries their count and the first of them.
 *
 * The module does not depend on the editor API.
 */

const builtins = require('./builtins');
const { spanOf } = require('./locate');
const T = require('./types');

/** Control-flow sentinel of a failed declaration header; carries no message and no trace. */
const FAIL = Object.freeze({ fail: true });

/** A lexical scope of local symbols. */
class Scope {

    #parent;
    #locals = new Map();

    constructor(parent) {
        this.#parent = parent;
    }

    has(name) {
        return this.#locals.has(name);
    }

    bind(symbol) {
        this.#locals.set(symbol.name, symbol);
    }

    find(name) {
        for (let scope = this; scope !== null; scope = scope.#parent) {
            const hit = scope.#locals.get(name);
            if (hit !== undefined) {
                return hit;
            }
        }
        return undefined;
    }
}

/** The scope of a position that sees no local name. Nothing is ever bound into it. */
const EMPTY = new Scope(null);

function newSymbol(kind, name, nameAt, node, extra) {
    return { kind, name, nameAt, node, refs: [], ...extra };
}

function admissibleTemplateParam(type) {
    if (type.tag === 'unknown') {
        return true;
    }
    if (type.tag === 'list') {
        return type.elem.tag !== 'list' && admissibleTemplateParam(type.elem);
    }
    if (T.same(type, builtins.MEASURE) || T.same(type, builtins.ANNOTATION) || T.same(type, builtins.ESCALATION)
        || T.same(type, builtins.DURATION_TERM)) {
        return true;
    }
    return type.tag === 'prim' && builtins.TEMPLATE_PRIMS.has(type.name);
}

/** Mutable state of one resolution. Single-use. */
class Resolver {

    #t;
    #diags;
    #open;
    #links;
    #linked = new Set();
    #globals = new Map();
    #ordered = [];
    #byToken = new Map();
    #builtins = new Map();

    constructor(tokens, diagnostics, open, links) {
        this.#t = tokens;
        this.#diags = diagnostics;
        this.#open = open;
        this.#links = links;
    }

    run(declarations) {
        for (const declaration of declarations) {
            this.#declare(declaration);
        }
        for (const symbol of new Set(this.#byToken.values())) {
            symbol.refs.sort((a, b) => a - b);
        }
        const byToken = this.#byToken;
        return Object.freeze({
            open: this.#open,
            globals: Object.freeze([...this.#ordered]),
            symbolAt: (index) => byToken.get(index) ?? null,
            // Reserved for the type checker: the occurrence is appended, and the checker restores the order of the occurrences when it is done.
            attach: (index, symbol) => {
                byToken.set(index, symbol);
                symbol.refs.push(index);
            },
        });
    }

    // ------------------------------------------------------------------
    // Declarations
    // ------------------------------------------------------------------

    #declare(d) {
        switch (d.kind) {
            case 'Import':
                this.#import(d);
                return;
            case 'Const':
                this.#header(() => this.#define(d, 'constant', { type: this.#type(d.type) }));
                this.#walk(d.init, EMPTY);
                return;
            case 'Schema':
                this.#header(() => {
                    const seen = new Set();
                    const fields = [];
                    for (const f of d.fields) {
                        if (seen.has(f.name)) {
                            this.#fail('E014', this.#between(f.first, f.nameAt), "duplicate field '" + f.name + "' in schema '" + d.name + "'");
                        }
                        seen.add(f.name);
                        fields.push(T.field(f.name, this.#type(f.type)));
                    }
                    if (builtins.typeNamed(d.name) !== null) {
                        this.#fail('E014', this.#between(d.first, d.nameAt), "schema name '" + d.name + "' collides with a built-in type");
                    }
                    this.#define(d, 'schema', { type: T.rec(d.name, fields) });
                });
                return;
            case 'Matrix':
                this.#header(() => {
                    const row = this.#type(d.schema);
                    if (row.tag !== 'rec' && row.tag !== 'unknown') {
                        this.#fail('E002', this.#between(d.schema.first, d.schema.last), 'matrix schema must be a record schema, not ' + T.show(row));
                    }
                    this.#define(d, 'matrix', { rowType: row });
                });
                for (const row of d.rows) {
                    for (const cell of row.cells) {
                        this.#walk(cell, EMPTY);
                    }
                }
                return;
            case 'Transform':
                this.#header(() => {
                    const from = this.#type(d.from);
                    const to = this.#type(d.to);
                    this.#define(d, 'transform', { type: T.func([from], to, T.Effect.PURE) });
                });
                this.#walk(d.body, EMPTY);
                return;
            case 'Expand':
                this.#walk(d.application, EMPTY);
                return;
            case 'Template':
                this.#template(d);
                return;
            case 'TemplateSpec':
                this.#templateSpec(d);
                return;
            case 'Rule':
                this.#header(() => {
                    const events = [];
                    d.eventAts.forEach((at, i) => {
                        const ev = builtins.event(d.events[i]);
                        if (ev === null) {
                            this.#fail('E025', this.#between(d.first, at), "unknown event type '" + d.events[i] + "'");
                        }
                        this.#mark(at, this.#eventSymbol(ev));
                        events.push(ev);
                    });
                    this.#define(d, 'rule', { events });
                });
                this.#walk(d.trigger, EMPTY);
                this.#walk(d.guard, EMPTY);
                this.#walk(d.verdict, EMPTY);
                return;
            case 'Automaton':
                this.#header(() => this.#automaton(d));
                return;
            default:
                return;
        }
    }

    #template(d) {
        const scope = new Scope(null);
        const params = [];
        const bind = (p, type) => {
            const symbol = newSymbol('template-parameter', p.name, p.nameAt, p, { type, owner: d.name });
            this.#mark(p.nameAt, symbol);
            scope.bind(symbol);
            params.push(symbol);
        };
        this.#header(() => {
            for (const p of d.params) {
                const type = this.#type(p.type);
                if (!admissibleTemplateParam(type)) {
                    this.#fail('E028', this.#between(p.first, p.last), 'type ' + T.show(type)
                        + ' is not admissible as a template parameter; admissible types are Measure, Annotation, Escalation, the Duration term, Duration, Int, Text, Rule, and lists of these');
                }
                if (scope.has(p.name)) {
                    this.#fail('E014', this.#between(p.first, p.nameAt), "duplicate template parameter '" + p.name + "'");
                }
                bind(p, type);
            }
            this.#define(d, 'template', { params, specs: [], scope, templateKind: d.templateKind });
        });
        // Parameters the header did not reach stay visible to the body, so one header fault does not turn every use of a parameter into an unknown name.
        for (const p of d.params) {
            if (!scope.has(p.name)) {
                bind(p, null);
            }
        }
        for (const constraint of d.constraints) {
            this.#walk(constraint, scope);
        }
        this.#walk(d.body, scope);
    }

    #templateSpec(d) {
        const primary = this.#globals.get(d.name);
        if (primary === undefined || primary.kind !== 'template') {
            if (!(this.#open && primary === undefined)) {
                this.#report('E001', this.#between(d.first, d.nameAt), "specialisation of unknown template '" + d.name + "'");
            }
            // Without the primary the parameters in scope of the body are not known, so the body is not resolved.
            return;
        }
        this.#mark(d.nameAt, primary);
        primary.specs.push(d);
        // Specialisation arguments are evaluated outside the template: they see no parameter.
        for (const arg of d.args) {
            if (arg.kind === 'GivenSpec') {
                this.#walk(arg.value, EMPTY);
            } else if (arg.kind === 'RangeSpec') {
                this.#walk(arg.lo, EMPTY);
                this.#walk(arg.hi, EMPTY);
            }
        }
        // The body sees every parameter of the primary by name, matched or not.
        this.#walk(d.body, primary.scope);
    }

    #automaton(d) {
        if (d.parent !== null) {
            const parent = this.#globals.get(d.parent);
            if (parent !== undefined && parent.kind === 'automaton') {
                this.#mark(d.parentAt, parent);
            } else if (!(this.#open && parent === undefined)) {
                this.#fail('E001', this.#between(d.first, d.parentAt), "unknown parent automaton '" + d.parent + "'");
            }
        }
        this.#define(d, 'automaton', {});
        for (const item of d.items) {
            if (item.kind === 'Override') {
                const ev = builtins.event(item.event);
                if (ev === null) {
                    this.#fail('E025', this.#between(item.first, item.eventAt), "unknown event type '" + item.event + "'");
                }
                this.#mark(item.eventAt, this.#eventSymbol(ev));
            }
            const rule = this.#globals.get(item.rule);
            if (rule !== undefined && rule.kind === 'rule') {
                this.#mark(item.ruleAt, rule);
                if (item.kind === 'Override' && rule.events[0].name !== item.event) {
                    this.#fail('E022', this.#between(item.first, item.ruleAt), "rule '" + item.rule + "' is bound to event '"
                        + rule.events[0].name + "' and cannot replace rules on '" + item.event + "'");
                }
            } else if (!(this.#open && rule === undefined)) {
                this.#fail('E022', this.#between(item.first, item.ruleAt), "'" + item.rule + "' does not name a rule");
            }
        }
    }

    /** Reports the outcome of linking an import and defines the names its units export. */
    #import(d) {
        const link = this.#links.get(d);
        const at = this.#between(d.first, d.nameAt);
        switch (link.status) {
            case 'inadmissible':
                this.#report('I003', at, "import path '" + d.path + "' must be a relative '.alam' path within the definitions directory");
                return;
            case 'cycle':
                this.#report('I002', at, "import cycle through '" + d.path + "'");
                return;
            case 'missing':
                this.#report('I001', at, "import '" + d.path + "' does not resolve to a readable source");
                return;
            case 'ok':
                break;
            default:
                return;
        }
        for (const unit of link.units) {
            if (this.#linked.has(unit.path)) {
                continue;
            }
            this.#linked.add(unit.path);
            if (unit.errors > 0) {
                this.#report('A003', at, "imported source '" + unit.path + "' has " + unit.errors + ' error(s); the first is ' + unit.firstError);
            }
            for (const name of unit.automata) {
                this.#diags.warning('W005', at, unit.path + ": automaton '" + name + "' is not armed through an import");
            }
            for (const exported of unit.symbols) {
                if (this.#globals.has(exported.name)) {
                    this.#report('E014', at, "duplicate definition of '" + exported.name + "' through import '" + unit.path + "'",
                        this.#firstOf(this.#globals.get(exported.name)));
                    continue;
                }
                const symbol = this.#proxy(exported);
                this.#globals.set(symbol.name, symbol);
                this.#ordered.push(symbol);
            }
        }
    }

    /** Builds the symbol that stands for an imported declaration. The symbols of the imported analysis are not used: their occurrences are tokens of another source. */
    #proxy(exported) {
        const extra = {
            origin: exported.origin, signatureText: exported.signature, documentationText: exported.documentation,
            type: exported.type, rowType: exported.rowType, events: exported.events,
        };
        if (exported.kind === 'template') {
            const scope = new Scope(null);
            extra.params = exported.params.map((p) => {
                const parameter = newSymbol('template-parameter', p.name, -1, null, {
                    type: p.type, owner: exported.name, origin: exported.origin,
                    signatureText: T.show(p.type) + ' ' + p.name + '  // parameter of template ' + exported.name, documentationText: null,
                });
                scope.bind(parameter);
                return parameter;
            });
            extra.specs = [];
            extra.scope = scope;
            extra.templateKind = exported.templateKind;
        }
        return newSymbol(exported.kind, exported.name, -1, null, extra);
    }

    /** Runs the header of a declaration; a fault ends the header and leaves the declaration undefined. */
    #header(run) {
        try {
            run();
        } catch (error) {
            if (error !== FAIL) {
                throw error;
            }
        }
    }

    #define(d, kind, extra) {
        if (this.#globals.has(d.name)) {
            this.#fail('E014', this.#between(d.first, d.nameAt), "duplicate definition of '" + d.name + "'", this.#firstOf(this.#globals.get(d.name)));
        }
        const symbol = newSymbol(kind, d.name, d.nameAt, d, extra);
        this.#globals.set(d.name, symbol);
        this.#ordered.push(symbol);
        this.#mark(d.nameAt, symbol);
    }

    // ------------------------------------------------------------------
    // Types
    // ------------------------------------------------------------------

    #type(node) {
        if (node.kind === 'ArrayType') {
            return T.list(this.#type(node.element));
        }
        if (node.name === 'Rule' && node.args.length > 0) {
            const events = [];
            for (const arg of node.args) {
                const ev = arg.kind === 'NamedType' && arg.args.length === 0 ? builtins.event(arg.name) : null;
                if (ev === null) {
                    this.#fail('E025', this.#between(arg.first, arg.last), 'Rule type arguments must be event names');
                }
                this.#mark(arg.nameAt, this.#eventSymbol(ev));
                events.push(ev);
            }
            this.#mark(node.nameAt, this.#builtin('head:Rule', 'type', 'Rule', 'Rule'));
            return T.ruleShape(events);
        }
        if (node.args.length > 0) {
            this.#fail('E002', this.#between(node.first, node.last), "type '" + node.name + "' takes no arguments");
        }
        const builtin = builtins.typeNamed(node.name);
        if (builtin !== null) {
            this.#mark(node.nameAt, this.#typeSymbol(builtin));
            return builtin;
        }
        const schema = this.#globals.get(node.name);
        if (schema !== undefined && schema.kind === 'schema') {
            this.#mark(node.nameAt, schema);
            return schema.type;
        }
        // A sum addressed by its path root is admissible as a declared type.
        const sum = builtins.sumByRoot(node.name);
        if (sum !== null) {
            this.#mark(node.nameAt, this.#typeSymbol(sum));
            return sum;
        }
        if (this.#open) {
            return T.unknown(node.name);
        }
        return this.#fail('E002', this.#t.span(node.nameAt), "unknown type '" + node.name + "'");
    }

    // ------------------------------------------------------------------
    // Expressions
    // ------------------------------------------------------------------

    /** Resolves an expression tree. The walk keeps its own work list, so its depth does not depend on the shape of the tree. */
    #walk(root, scope) {
        const work = [[root, scope]];
        while (work.length > 0) {
            const [node, at] = work.pop();
            this.#visit(node, at, work);
        }
    }

    #visit(node, scope, work) {
        // Children are pushed in reverse, so they are visited in source order.
        const later = (at, nodes) => {
            for (let i = nodes.length - 1; i >= 0; i--) {
                if (nodes[i] !== null) {
                    work.push([nodes[i], at]);
                }
            }
        };
        switch (node.kind) {
            case 'NameRef':
                this.#name(node, scope);
                return;
            case 'PathRef':
                this.#path(node.segments, node.segmentAts, true);
                return;
            case 'Member':
                if (this.#composes(node, scope)) {
                    this.#mark(node.nameAt, this.#globals.get(node.name));
                }
                later(scope, [node.receiver]);
                return;
            case 'Call': {
                const callee = node.callee;
                // An intrinsic is applied by name and yields to any declaration of that name, local or global.
                if (callee.kind === 'NameRef' && scope.find(callee.name) === undefined && !this.#globals.has(callee.name)
                    && builtins.intrinsic(callee.name) !== null) {
                    this.#mark(callee.at, this.#builtin('intrinsic:' + callee.name, 'intrinsic', callee.name, callee.name));
                    later(scope, node.args);
                } else {
                    later(scope, [callee, ...node.args]);
                }
                return;
            }
            case 'Instantiate':
                this.#instantiate(node);
                later(scope, node.args);
                return;
            case 'RecordLit':
                this.#construct(node.target);
                later(scope, node.fields.map((f) => f.value));
                return;
            case 'With':
                later(scope, [node.base, ...node.fields.map((f) => f.value)]);
                return;
            case 'ListLit':
                later(scope, node.items);
                return;
            case 'Lambda': {
                const inner = new Scope(scope);
                node.params.forEach((name, i) => {
                    if (inner.has(name)) {
                        this.#report('E014', this.#between(node.at, node.paramAts[i]), "duplicate lambda parameter '" + name + "'");
                        return;
                    }
                    const symbol = newSymbol('parameter', name, node.paramAts[i], node, {});
                    this.#mark(node.paramAts[i], symbol);
                    inner.bind(symbol);
                });
                later(inner, [node.body]);
                return;
            }
            case 'Match':
                for (const arm of node.arms) {
                    if (arm.pattern.kind === 'PathPat') {
                        this.#path(arm.pattern.segments, arm.pattern.segmentAts, false);
                    }
                }
                later(scope, [node.subject, ...node.arms.flatMap((arm) => [arm.guard, arm.body])]);
                return;
            case 'Select':
                later(scope, [...node.branches.flatMap((b) => [b.cond, b.body]), node.otherwise]);
                return;
            case 'Where': {
                // Each binding sees the bindings before it and not itself. One scope per binding expresses that without ordering the walk.
                let current = scope;
                const names = new Set();
                const tasks = [];
                for (const b of node.bindings) {
                    tasks.push([b.value, current]);
                    if (names.has(b.name)) {
                        this.#report('E014', this.#t.span(b.nameAt), "duplicate binding '" + b.name + "'");
                        continue;
                    }
                    names.add(b.name);
                    const symbol = newSymbol('binding', b.name, b.nameAt, b, {});
                    this.#mark(b.nameAt, symbol);
                    current = new Scope(current);
                    current.bind(symbol);
                }
                tasks.push([node.body, current]);
                for (let i = tasks.length - 1; i >= 0; i--) {
                    work.push(tasks[i]);
                }
                return;
            }
            case 'Binary':
                later(scope, [node.left, node.right]);
                return;
            case 'Unary':
                later(scope, [node.operand]);
                return;
            default:
                // Literals name nothing.
                return;
        }
    }

    #name(node, scope) {
        const local = scope.find(node.name);
        if (local !== undefined) {
            this.#mark(node.at, local);
            return;
        }
        const global = this.#globals.get(node.name);
        if (global !== undefined) {
            this.#mark(node.at, global);
            return;
        }
        if (builtins.intrinsic(node.name) !== null) {
            this.#mark(node.at, this.#builtin('intrinsic:' + node.name, 'intrinsic', node.name, node.name));
            return;
        }
        const fn = builtins.fn(node.name);
        if (fn !== null) {
            this.#mark(node.at, this.#builtin('function:' + node.name, 'function', node.name, fn));
            return;
        }
        if (!this.#open) {
            this.#report('E001', this.#t.span(node.at), "unknown name '" + node.name + "'");
        }
    }

    #path(segments, ats, report) {
        if (segments.length === 2) {
            if (segments[0] === 'Guard' && segments[1] === 'Always') {
                const symbol = this.#builtin('guard:Always', 'guard', 'Guard::Always', builtins.ALWAYS_GUARD);
                this.#mark(ats[0], symbol);
                this.#mark(ats[1], symbol);
                return;
            }
            const sum = builtins.sumByRoot(segments[0]);
            if (sum !== null) {
                this.#mark(ats[0], this.#typeSymbol(sum));
                const ctor = T.ctorOf(sum, segments[1]);
                if (ctor !== null) {
                    this.#mark(ats[1], this.#builtin('ctor:' + sum.name + '::' + ctor.name, 'constructor', sum.name + '::' + ctor.name, { sum, ctor }));
                    return;
                }
            }
        }
        if (report) {
            this.#report('E001', this.#between(ats[0], ats[ats.length - 1]), "unknown path '" + segments.join('::') + "'");
        }
    }

    /** Resolves the target of an instantiation in expression position. Templates live in the global namespace only; a local of the same name does not stand in for one. */
    #instantiate(node) {
        const target = node.target;
        if (target.kind !== 'NameRef') {
            return;
        }
        if (target.name === 'Step' || target.name === 'Rule') {
            this.#mark(target.at, this.#builtin('head:' + target.name, 'type', target.name, target.name));
            return;
        }
        const template = this.#globals.get(target.name);
        if (template !== undefined && template.kind === 'template') {
            this.#mark(target.at, template);
        } else if (!(this.#open && template === undefined)) {
            this.#report('E001', this.#t.span(target.at), "unknown template '" + target.name + "'");
        }
    }

    /** Resolves the target of a record construction. Event names in 'Step<E>' and 'Rule<E, ...>' are not expressions and are resolved here. */
    #construct(target) {
        if (target === null) {
            return;
        }
        if (target.kind === 'NameRef') {
            const builtin = target.name === 'Sanction' ? builtins.SANCTION : target.name === 'Layout' ? builtins.LAYOUT : null;
            if (builtin !== null) {
                this.#mark(target.at, this.#typeSymbol(builtin));
                return;
            }
            const schema = this.#globals.get(target.name);
            if (schema !== undefined && schema.kind === 'schema') {
                this.#mark(target.at, schema);
            }
            return;
        }
        if (target.kind === 'PathRef') {
            this.#path(target.segments, target.segmentAts, false);
            return;
        }
        if (target.kind !== 'Instantiate' || target.target.kind !== 'NameRef') {
            return;
        }
        const head = target.target;
        if (head.name === 'Step') {
            this.#mark(head.at, this.#builtin('head:Step', 'type', 'Step', 'Step'));
            const arg = target.args[0];
            const ev = target.args.length === 1 && arg.kind === 'NameRef' ? builtins.event(arg.name) : null;
            if (ev !== null) {
                this.#mark(arg.at, this.#eventSymbol(ev));
            }
        } else if (head.name === 'Rule') {
            this.#mark(head.at, this.#builtin('head:Rule', 'type', 'Rule', 'Rule'));
            for (const arg of target.args) {
                const ev = arg.kind === 'NameRef' ? builtins.event(arg.name) : null;
                if (ev === null) {
                    this.#report('E025', this.#t.span(arg.at), 'Rule arguments must be event names');
                    return;
                }
                this.#mark(arg.at, this.#eventSymbol(ev));
            }
        }
    }

    /** Reports whether a member access is a composition of transforms: its receiver chain bottoms out in a global transform and every member name on the way names one. No value of function type can be reached any other way, so the test needs no types. */
    #composes(member, scope) {
        let node = member;
        while (node.kind === 'Member') {
            if (this.#globals.get(node.name)?.kind !== 'transform') {
                return false;
            }
            node = node.receiver;
        }
        return node.kind === 'NameRef' && scope.find(node.name) === undefined && this.#globals.get(node.name)?.kind === 'transform';
    }

    // ------------------------------------------------------------------
    // Symbols and reporting
    // ------------------------------------------------------------------

    #builtin(key, kind, name, subject) {
        let symbol = this.#builtins.get(key);
        if (symbol === undefined) {
            symbol = newSymbol(kind, name, -1, null, { subject });
            this.#builtins.set(key, symbol);
        }
        return symbol;
    }

    #typeSymbol(type) {
        const kind = type.tag === 'sum' ? 'sum' : type.tag === 'rec' ? 'record' : 'type';
        return this.#builtin(kind + ':' + type.name, kind, type.name, type);
    }

    #eventSymbol(ev) {
        return this.#builtin('event:' + ev.name, 'event', ev.name, ev);
    }

    #mark(at, symbol) {
        this.#byToken.set(at, symbol);
        symbol.refs.push(at);
    }

    #between(first, last) {
        return spanOf(this.#t, first, last);
    }

    /** Returns the related position of the definition a duplicate collides with: its name in this unit, or in the source that declares it. */
    #firstOf(symbol) {
        const message = "first definition of '" + symbol.name + "'";
        if (symbol.nameAt >= 0) {
            return [{ span: this.#t.span(symbol.nameAt), message }];
        }
        return symbol.origin ? [{ file: symbol.origin.file, span: symbol.origin.span, message }] : undefined;
    }

    #report(code, at, message, related) {
        this.#diags.error(code, at, message, related);
    }

    #fail(code, at, message, related) {
        this.#report(code, at, message, related);
        throw FAIL;
    }
}

/**
 * Resolves the names of one compilation unit.
 *
 * @param {import('./tokens').TokenBuffer} tokens the token buffer
 * @param {Array<object>} declarations the declaration nodes of the unit
 * @param {import('./diagnostics').Diagnostics} diagnostics the sink receiving resolution diagnostics
 * @param {Map<object, object>} links the link record of every import declaration of the unit, by node
 * @returns {{open: boolean, globals: ReadonlyArray<object>, symbolAt: function(number): (object|null), attach: function(number, object): void}} whether names an import may supply are withheld from diagnostics, the symbols visible at the top level in order of definition, the lookup from a token index to the symbol it denotes, and the entry through which the type checker records the occurrences it alone can resolve
 */
function resolve(tokens, declarations, diagnostics, links) {
    // An import that is not linked, or that brings a source with errors, may supply names this unit cannot see.
    const open = [...links.values()].some((link) => link.status !== 'ok' || link.units.some((unit) => unit.errors > 0));
    return new Resolver(tokens, diagnostics, open, links).run(declarations);
}

module.exports = { resolve };