'use strict';

/**
 * Recursive-descent parser of the ALAM definition language.
 *
 * The parser consumes a terminated token buffer and yields the declaration nodes of one compilation unit. A well-formed declaration is retained whatever happens to its siblings: on a syntax violation the enclosing declaration is abandoned, a diagnostic is reported, and the cursor is resynchronised to the next declaration keyword.
 *
 * Nodes are frozen plain objects. Every node carries 'kind', the inclusive token range 'first'..'last' it was parsed from, and 'at', the token whose position the compiler attributes the node to: the operator of a binary operation, the opening parenthesis of a call, the dot of a member access, the brace of a construction, the keyword of an update or a binding block, and the first token otherwise. Names are carried beside the index of their token ('name' and 'nameAt'), so features address a name without a second scan.
 *
 * Two constructions need lookahead beyond one token. An instantiation argument list after a name or path is parsed speculatively: the cursor is saved, diagnostics are suppressed, and on any failure the cursor is restored and '<' is left to the relational operator. A lambda is recognised by scanning its parameter list up to '->' without reporting; its body is parsed outside speculation, and a fault in the body abandons the declaration with that one diagnostic.
 *
 * Where a type-argument or specialisation-argument list is followed at once by '=', maximal munch yields '>='. The parser splits that token into a closing angle and a pending assignment; the pending half never outlives its declaration.
 *
 * A diagnostic starts at the position the compiler reports and extends to the end of the offending token. Codes: P001 expected token; P002 expected declaration; P003 expected expression; P004 wildcard not permitted; P006 path segment requires a name path; P007 expand requires an application; P008 expected pattern; P009 empty constraint block; P010 duplicate field initializer; P011 expected template parameter; P014 select without a conditional branch; P015 expected binding name; P016 duplicate binding; P017 empty binding block; P018 otherwise not final; P019 select without otherwise; P020 expected import path; P021 invalid automaton priority; A001 nesting beyond the analyzer bound. A001 belongs to the analyzer alone: the bound keeps parsing total over arbitrarily nested input.
 *
 * The module does not depend on the editor API.
 */

const { KEYWORDS } = require('../language');
const { span } = require('./diagnostics');
const duration = require('./duration');
const { TokenKind: K } = require('./tokens');

/** Control-flow sentinel of an abandoned declaration; carries no message and no trace. */
const ABORT = Object.freeze({ abort: true });

/** Deepest admitted nesting of expressions and of types. */
const MAX_NESTING = 200;

/** Largest admitted magnitude of an automaton priority. */
const MAX_PRIORITY = 1000000n;

const KEYWORD_KINDS = new Set(KEYWORDS.map((word) => K['KW_' + word.toUpperCase()]));

const DECLARATION_KINDS = new Set([
    K.KW_IMPORT, K.KW_CONST, K.KW_SCHEMA, K.KW_MATRIX, K.KW_TRANSFORM, K.KW_EXPAND, K.KW_TEMPLATE, K.KW_RULE, K.KW_AUTOMATON,
]);

/** Tokens that may follow the closing angle of an instantiation argument list. */
const FOLLOWS_INSTANTIATION = new Set([
    K.LPAREN, K.LBRACE, K.RPAREN, K.RBRACE, K.RBRACKET, K.COMMA, K.SEMI, K.DOT, K.FATARROW, K.KW_WITH, K.KW_WHERE,
]);

/** Binary operators by precedence level, loosest first. */
const BINARY_LEVELS = Object.freeze([
    new Map([[K.PIPEPIPE, 'OR']]),
    new Map([[K.AMPAMP, 'AND']]),
    new Map([[K.EQEQ, 'EQ'], [K.BANGEQ, 'NE']]),
    new Map([[K.LT, 'LT'], [K.GT, 'GT'], [K.LE, 'LE'], [K.GE, 'GE'], [K.TILDE, 'MATCHES']]),
    new Map([[K.PLUS, 'ADD'], [K.MINUS, 'SUB']]),
    new Map([[K.STAR, 'MUL'], [K.SLASH, 'DIV'], [K.PERCENT, 'MOD']]),
]);

/** Level of the additive grammar, the one instantiation and specialisation arguments are parsed at so that a closing angle is never consumed as an operator. */
const ADDITIVE_LEVEL = 4;

function isConstructible(node) {
    return node.kind === 'NameRef' || node.kind === 'PathRef' || node.kind === 'Instantiate';
}

/** Mutable cursor over one token buffer. Single-use. */
class Parser {

    #t;
    #diags;
    #cur = 0;
    #prev = 0;
    #speculation = 0;
    #nesting = 0;
    #pendingAssign = false;

    constructor(tokens, diagnostics) {
        this.#t = tokens;
        this.#diags = diagnostics;
    }

    // ------------------------------------------------------------------
    // Compilation unit
    // ------------------------------------------------------------------

    unit() {
        const out = [];
        while (!this.#at(K.EOF)) {
            try {
                out.push(this.#declaration());
            } catch (error) {
                if (error !== ABORT) {
                    throw error;
                }
                this.#syncTopLevel();
            }
        }
        return out;
    }

    #declaration() {
        // A pending half of a split '>=' belongs to the declaration that split it.
        this.#pendingAssign = false;
        switch (this.#kind()) {
            case K.KW_IMPORT: return this.#importDecl();
            case K.KW_CONST: return this.#constDecl();
            case K.KW_SCHEMA: return this.#schemaDecl();
            case K.KW_MATRIX: return this.#matrixDecl();
            case K.KW_TRANSFORM: return this.#transformDecl();
            case K.KW_EXPAND: return this.#expandDecl();
            case K.KW_TEMPLATE: return this.#templateDecl();
            case K.KW_RULE: return this.#ruleDecl();
            case K.KW_AUTOMATON: return this.#automatonDecl();
            default:
                this.#report('P002', 'expected a declaration but found ' + this.#describe());
                throw ABORT;
        }
    }

    // ------------------------------------------------------------------
    // Declarations
    // ------------------------------------------------------------------

    #importDecl() {
        const first = this.#cur;
        this.#expect(K.KW_IMPORT, "expected 'import'");
        if (!this.#at(K.TEXT)) {
            this.#report('P020', 'expected a quoted import path but found ' + this.#describe());
            throw ABORT;
        }
        const nameAt = this.#cur;
        const path = this.#t.textValue(nameAt);
        this.#advance();
        this.#expect(K.SEMI, "expected ';' after import path");
        return this.#node('Import', first, first, { name: null, nameAt, path });
    }

    #constDecl() {
        const first = this.#cur;
        this.#expect(K.KW_CONST, "expected 'const'");
        const type = this.#type();
        const nameAt = this.#ident('constant name');
        this.#expectAssign();
        const init = this.#expr();
        this.#expect(K.SEMI, "expected ';' after constant initializer");
        return this.#node('Const', first, first, { name: this.#lexeme(nameAt), nameAt, type, init });
    }

    #schemaDecl() {
        const first = this.#cur;
        this.#expect(K.KW_SCHEMA, "expected 'schema'");
        const nameAt = this.#ident('schema name');
        const name = this.#lexeme(nameAt);
        this.#expect(K.LBRACE, "expected '{' after schema name");
        const fields = [];
        while (!this.#at(K.RBRACE) && !this.#at(K.EOF)) {
            const fieldFirst = this.#cur;
            const type = this.#type();
            const fieldAt = this.#nameLike('field name');
            this.#expect(K.SEMI, "expected ';' after schema field");
            fields.push(this.#node('SchemaField', fieldFirst, fieldFirst, { name: this.#lexeme(fieldAt), nameAt: fieldAt, type }));
        }
        this.#expect(K.RBRACE, "expected '}' to close schema '" + name + "'");
        return this.#node('Schema', first, first, { name, nameAt, fields });
    }

    #matrixDecl() {
        const first = this.#cur;
        this.#expect(K.KW_MATRIX, "expected 'matrix'");
        this.#expect(K.LT, "expected '<' after 'matrix'");
        const schema = this.#type();
        this.#expectCloseAngle();
        const nameAt = this.#ident('matrix name');
        const name = this.#lexeme(nameAt);
        this.#expect(K.LBRACE, "expected '{' after matrix name");
        const rows = [];
        while (!this.#at(K.RBRACE) && !this.#at(K.EOF)) {
            const rowFirst = this.#cur;
            this.#expect(K.KW_ROW, "expected 'row'");
            this.#expect(K.LPAREN, "expected '(' after 'row'");
            const cells = [];
            if (!this.#at(K.RPAREN)) {
                cells.push(this.#expr());
                while (this.#eat(K.COMMA)) {
                    cells.push(this.#expr());
                }
            }
            this.#expect(K.RPAREN, "expected ')' to close row");
            this.#expect(K.SEMI, "expected ';' after row");
            rows.push(this.#node('MatrixRow', rowFirst, rowFirst, { cells }));
        }
        this.#expect(K.RBRACE, "expected '}' to close matrix '" + name + "'");
        return this.#node('Matrix', first, first, { name, nameAt, schema, rows });
    }

    #transformDecl() {
        const first = this.#cur;
        this.#expect(K.KW_TRANSFORM, "expected 'transform'");
        this.#expect(K.LT, "expected '<' after 'transform'");
        const from = this.#type();
        this.#expect(K.ARROW, "expected '->' between transform source and target types");
        const to = this.#type();
        this.#expectCloseAngle();
        const nameAt = this.#ident('transform name');
        this.#expectAssign();
        const body = this.#expr();
        this.#expect(K.SEMI, "expected ';' after transform body");
        return this.#node('Transform', first, first, { name: this.#lexeme(nameAt), nameAt, from, to, body });
    }

    #expandDecl() {
        const first = this.#cur;
        this.#expect(K.KW_EXPAND, "expected 'expand'");
        const application = this.#expr();
        if (application.kind !== 'Call') {
            this.#report('P007', "'expand' requires a transform application of the form name(argument)");
        }
        this.#expect(K.SEMI, "expected ';' after expansion");
        return this.#node('Expand', first, first, { name: null, nameAt: first, application });
    }

    #templateDecl() {
        const first = this.#cur;
        this.#expect(K.KW_TEMPLATE, "expected 'template'");
        this.#expect(K.LT, "expected '<' after 'template'");
        if (this.#eat(K.GT)) {
            return this.#templateSpec(first);
        }
        const params = [];
        do {
            const paramFirst = this.#cur;
            const type = this.#type();
            if (!this.#at(K.IDENT)) {
                this.#report('P011', 'expected a template parameter name');
                throw ABORT;
            }
            const paramAt = this.#ident('parameter name');
            params.push(this.#node('TemplateParam', paramFirst, paramFirst, { name: this.#lexeme(paramAt), nameAt: paramAt, type }));
        } while (this.#eat(K.COMMA));
        this.#expectCloseAngle();

        const constraints = [];
        if (this.#eat(K.KW_WHERE)) {
            this.#expect(K.LBRACE, "expected '{' after 'where'");
            if (this.#at(K.RBRACE)) {
                this.#report('P009', 'constraint block must contain at least one constraint');
            }
            while (!this.#at(K.RBRACE) && !this.#at(K.EOF)) {
                constraints.push(this.#expr());
                this.#expect(K.SEMI, "expected ';' after constraint");
            }
            this.#expect(K.RBRACE, "expected '}' to close constraint block");
        }
        const templateKind = this.#templateKind();
        const nameAt = this.#ident('template name');
        this.#expectAssign();
        const body = this.#expr();
        this.#expect(K.SEMI, "expected ';' after template body");
        return this.#node('Template', first, first, { name: this.#lexeme(nameAt), nameAt, templateKind, params, constraints, body });
    }

    #templateSpec(first) {
        const templateKind = this.#templateKind();
        const nameAt = this.#ident('specialised template name');
        this.#expect(K.LT, "expected '<' to open specialisation arguments");
        const args = [];
        do {
            if (this.#at(K.WILDCARD)) {
                const at = this.#cur;
                this.#advance();
                args.push(this.#node('AnySpec', at, at, {}));
                continue;
            }
            // Specialisation arguments share the instantiation-argument grammar: additive only, so the closing '>' survives. A '..' between two arguments forms an inclusive range.
            const lo = this.#binary(ADDITIVE_LEVEL);
            if (this.#eat(K.DOTDOT)) {
                const hi = this.#binary(ADDITIVE_LEVEL);
                args.push(this.#node('RangeSpec', lo.first, lo.at, { lo, hi }));
            } else {
                args.push(this.#node('GivenSpec', lo.first, lo.at, { value: lo }));
            }
        } while (this.#eat(K.COMMA));
        this.#expectCloseAngle();
        this.#expectAssign();
        const body = this.#expr();
        this.#expect(K.SEMI, "expected ';' after specialisation body");
        return this.#node('TemplateSpec', first, first, { name: this.#lexeme(nameAt), nameAt, templateKind, args, body });
    }

    #templateKind() {
        if (this.#eat(K.KW_VERDICT)) {
            return 'VERDICT';
        }
        if (this.#eat(K.KW_GUARD)) {
            return 'GUARD';
        }
        this.#report('P001', "expected 'verdict' or 'guard' but found " + this.#describe());
        throw ABORT;
    }

    #ruleDecl() {
        const first = this.#cur;
        this.#expect(K.KW_RULE, "expected 'rule'");
        this.#expect(K.LT, "expected '<' after 'rule'");
        const eventAts = [this.#ident('event type name')];
        while (this.#eat(K.COMMA)) {
            eventAts.push(this.#ident('event type name'));
        }
        this.#expectCloseAngle();
        const nameAt = this.#ident('rule name');
        const name = this.#lexeme(nameAt);
        // 'exclusive' is contextual: it is reserved only between a rule name and its body, so the word stays an ordinary identifier everywhere else.
        const exclusive = this.#eatWord('exclusive');
        this.#expect(K.LBRACE, "expected '{' after rule name");

        this.#expect(K.KW_CONDITION, "expected 'condition'");
        this.#expect(K.LBRACE, "expected '{' after 'condition'");
        const triggerAt = this.#cur;
        this.#expect(K.KW_TRIGGER, "expected 'trigger'");
        this.#expectAssign();
        const trigger = this.#expr();
        this.#expect(K.SEMI, "expected ';' after trigger expression");
        const guardAt = this.#cur;
        this.#expect(K.KW_GUARD, "expected 'guard'");
        this.#expectAssign();
        const guard = this.#expr();
        this.#expect(K.SEMI, "expected ';' after guard expression");
        this.#expect(K.RBRACE, "expected '}' to close condition block");

        this.#expect(K.FATARROW, "expected '=>' between condition and verdict");
        const verdictAt = this.#cur;
        this.#expect(K.KW_VERDICT, "expected 'verdict' after '=>'");
        this.#expectAssign();
        const verdict = this.#expr();
        this.#expect(K.SEMI, "expected ';' after verdict expression");
        this.#expect(K.RBRACE, "expected '}' to close rule '" + name + "'");
        return this.#node('Rule', first, first, {
            name, nameAt, events: eventAts.map((at) => this.#lexeme(at)), eventAts, exclusive,
            trigger, triggerAt, guard, guardAt, verdict, verdictAt,
        });
    }

    #automatonDecl() {
        const first = this.#cur;
        this.#expect(K.KW_AUTOMATON, "expected 'automaton'");
        const nameAt = this.#ident('automaton name');
        const name = this.#lexeme(nameAt);
        let parent = null;
        let parentAt = -1;
        if (this.#eat(K.COLON)) {
            parentAt = this.#ident('parent automaton name');
            parent = this.#lexeme(parentAt);
        }
        this.#expect(K.LBRACE, "expected '{' after automaton header");
        const items = [];
        let priority = 0;
        let priorityItem = null;
        while (!this.#at(K.RBRACE) && !this.#at(K.EOF)) {
            const itemAt = this.#cur;
            // 'priority' is contextual: every other automaton item opens with a keyword, so an identifier in item position can only be this word.
            if (this.#atWord('priority')) {
                this.#advance();
                const negative = this.#eat(K.MINUS);
                if (!this.#at(K.INT)) {
                    this.#report('P021', 'expected an integer priority but found ' + this.#describe());
                    throw ABORT;
                }
                const magnitude = this.#t.intValue(this.#cur);
                this.#advance();
                if (priorityItem !== null) {
                    this.#report('P021', "automaton '" + name + "' declares its priority more than once", this.#between(itemAt, this.#prev));
                    throw ABORT;
                }
                if (magnitude > MAX_PRIORITY) {
                    this.#report('P021', 'priority magnitude exceeds 1000000', this.#between(itemAt, this.#prev));
                    throw ABORT;
                }
                priority = Number(negative ? -magnitude : magnitude);
                priorityItem = this.#node('Priority', itemAt, itemAt, { value: priority });
            } else if (this.#eat(K.KW_USE)) {
                const ruleAt = this.#ident('rule name');
                items.push(this.#node('Use', itemAt, itemAt, { rule: this.#lexeme(ruleAt), ruleAt }));
            } else if (this.#eat(K.KW_OVERRIDE)) {
                this.#expect(K.LT, "expected '<' after 'override'");
                const eventAt = this.#ident('event type name');
                this.#expectCloseAngle();
                this.#expect(K.KW_USE, "expected 'use' after override event");
                const ruleAt = this.#ident('rule name');
                items.push(this.#node('Override', itemAt, itemAt, {
                    event: this.#lexeme(eventAt), eventAt, rule: this.#lexeme(ruleAt), ruleAt,
                }));
            } else {
                this.#report('P001', "expected 'use' or 'override' but found " + this.#describe());
                throw ABORT;
            }
            this.#expect(K.SEMI, "expected ';' after automaton item");
        }
        this.#expect(K.RBRACE, "expected '}' to close automaton '" + name + "'");
        return this.#node('Automaton', first, first, { name, nameAt, parent, parentAt, priority, priorityItem, items });
    }

    // ------------------------------------------------------------------
    // Types
    // ------------------------------------------------------------------

    #type() {
        this.#nesting++;
        try {
            this.#requireDepth();
            const first = this.#cur;
            const nameAt = this.#ident('type name');
            const args = [];
            if (this.#eat(K.LT)) {
                args.push(this.#type());
                while (this.#eat(K.COMMA)) {
                    args.push(this.#type());
                }
                this.#expectCloseAngle();
            }
            let type = this.#node('NamedType', first, first, { name: this.#lexeme(nameAt), nameAt, args });
            while (this.#at(K.LBRACKET)) {
                const at = this.#cur;
                this.#advance();
                this.#expect(K.RBRACKET, "expected ']' in array type");
                type = this.#node('ArrayType', first, at, { element: type });
            }
            return type;
        } finally {
            this.#nesting--;
        }
    }

    // ------------------------------------------------------------------
    // Expressions (precedence climbing)
    // ------------------------------------------------------------------

    /** Parses a full expression, trailing binding blocks included. The binding form binds looser than every operator: the block scopes over the entire preceding expression. */
    #expr() {
        let body = this.#binary(0);
        while (this.#at(K.KW_WHERE) && this.#kindAt(this.#cur + 1) === K.LBRACE) {
            body = this.#bindingBlock(body);
        }
        return body;
    }

    #bindingBlock(body) {
        const at = this.#cur;
        this.#expect(K.KW_WHERE, "expected 'where'");
        this.#expect(K.LBRACE, "expected '{' after 'where'");
        const bindings = [];
        const seen = new Set();
        while (!this.#at(K.RBRACE) && !this.#at(K.EOF)) {
            if (!this.#at(K.IDENT)) {
                this.#report('P015', 'expected a binding name but found ' + this.#describe());
                throw ABORT;
            }
            const nameAt = this.#cur;
            const name = this.#lexeme(nameAt);
            this.#advance();
            this.#expect(K.ASSIGN, "expected '=' after binding name");
            const value = this.#expr();
            if (seen.has(name)) {
                this.#report('P016', "duplicate binding '" + name + "'", this.#t.span(nameAt));
            }
            seen.add(name);
            bindings.push(this.#node('Binding', nameAt, nameAt, { name, nameAt, value }));
            if (!this.#eat(K.COMMA)) {
                break;
            }
        }
        this.#expect(K.RBRACE, "expected '}' to close binding block");
        if (bindings.length === 0) {
            this.#report('P017', 'binding block must contain at least one binding', this.#t.span(at));
            throw ABORT;
        }
        return this.#node('Where', body.first, at, { body, bindings });
    }

    /** Parses the left-associative binary operators of one precedence level and of every tighter one. */
    #binary(level) {
        if (level === BINARY_LEVELS.length) {
            return this.#unary();
        }
        const operators = BINARY_LEVELS[level];
        let left = this.#binary(level + 1);
        for (;;) {
            const op = operators.get(this.#kind());
            if (op === undefined) {
                return left;
            }
            const at = this.#cur;
            this.#advance();
            const right = this.#binary(level + 1);
            left = this.#node('Binary', left.first, at, { op, left, right });
        }
    }

    #unary() {
        // Every nested expression passes through this production once, so the counter measures expression depth.
        this.#nesting++;
        try {
            this.#requireDepth();
            if (this.#at(K.BANG) || this.#at(K.MINUS)) {
                const at = this.#cur;
                const op = this.#at(K.BANG) ? 'NOT' : 'NEG';
                this.#advance();
                const operand = this.#unary();
                return this.#node('Unary', at, at, { op, operand });
            }
            return this.#postfix();
        } finally {
            this.#nesting--;
        }
    }

    #postfix() {
        let e = this.#primary();
        for (;;) {
            switch (this.#kind()) {
                case K.LPAREN: {
                    const at = this.#cur;
                    this.#advance();
                    const args = [];
                    if (!this.#at(K.RPAREN)) {
                        args.push(this.#expr());
                        while (this.#eat(K.COMMA)) {
                            args.push(this.#expr());
                        }
                    }
                    this.#expect(K.RPAREN, "expected ')' to close argument list");
                    e = this.#node('Call', e.first, at, { callee: e, args });
                    break;
                }
                case K.DOT: {
                    const at = this.#cur;
                    this.#advance();
                    const nameAt = this.#nameLike('member name');
                    e = this.#node('Member', e.first, at, { receiver: e, name: this.#lexeme(nameAt), nameAt });
                    break;
                }
                case K.COLONCOLON: {
                    const at = this.#cur;
                    this.#advance();
                    const segmentAt = this.#ident('path segment');
                    const segment = this.#lexeme(segmentAt);
                    if (e.kind === 'NameRef') {
                        e = this.#node('PathRef', e.first, e.at, { segments: [e.name, segment], segmentAts: [e.at, segmentAt] });
                    } else if (e.kind === 'PathRef') {
                        e = this.#node('PathRef', e.first, e.at, {
                            segments: [...e.segments, segment], segmentAts: [...e.segmentAts, segmentAt],
                        });
                    } else {
                        this.#report('P006', "'::' requires a name path on its left", this.#t.span(at));
                        throw ABORT;
                    }
                    break;
                }
                case K.LBRACE: {
                    if (!isConstructible(e)) {
                        return e;
                    }
                    const at = this.#cur;
                    this.#advance();
                    const fields = this.#recordBody();
                    e = this.#node('RecordLit', e.first, at, { target: e, fields });
                    break;
                }
                case K.KW_WITH: {
                    const at = this.#cur;
                    this.#advance();
                    this.#expect(K.LBRACE, "expected '{' after 'with'");
                    const fields = this.#recordBody();
                    e = this.#node('With', e.first, at, { base: e, fields });
                    break;
                }
                case K.LT: {
                    if (e.kind !== 'NameRef' && e.kind !== 'PathRef') {
                        return e;
                    }
                    const args = this.#tryInstantiationArgs();
                    if (args === null) {
                        return e;
                    }
                    e = this.#node('Instantiate', e.first, e.at, { target: e, args });
                    break;
                }
                default:
                    return e;
            }
        }
    }

    /** Speculatively parses an instantiation argument list at the current '<'. Returns the arguments on success; restores the cursor and returns null on any failure, in which case the '<' is left for the relational operator. */
    #tryInstantiationArgs() {
        const save = this.#cur;
        const savePrev = this.#prev;
        this.#speculation++;
        try {
            this.#advance();
            const args = [this.#binary(ADDITIVE_LEVEL)];
            while (this.#eat(K.COMMA)) {
                args.push(this.#binary(ADDITIVE_LEVEL));
            }
            if (this.#at(K.GT)) {
                this.#advance();
                if (FOLLOWS_INSTANTIATION.has(this.#kind())) {
                    return args;
                }
            }
        } catch (error) {
            if (error !== ABORT) {
                throw error;
            }
        } finally {
            this.#speculation--;
        }
        this.#cur = save;
        this.#prev = savePrev;
        return null;
    }

    #primary() {
        const at = this.#cur;
        switch (this.#kind()) {
            case K.INT: {
                const value = this.#t.intValue(at);
                this.#advance();
                return this.#node('IntLit', at, at, { value });
            }
            case K.REAL: {
                const value = this.#t.realValue(at);
                this.#advance();
                return this.#node('RealLit', at, at, { value });
            }
            case K.DURATION: {
                const millis = duration.millis(this.#lexeme(at));
                this.#advance();
                return this.#node('DurLit', at, at, { millis });
            }
            case K.TEXT: {
                const value = this.#t.textValue(at);
                this.#advance();
                return this.#node('TextLit', at, at, { value });
            }
            case K.RULE_ID: {
                const id = this.#lexeme(at);
                this.#advance();
                return this.#node('RuleLit', at, at, { id });
            }
            case K.KW_TRUE:
            case K.KW_FALSE: {
                const value = this.#at(K.KW_TRUE);
                this.#advance();
                return this.#node('BoolLit', at, at, { value });
            }
            case K.IDENT: {
                const name = this.#lexeme(at);
                this.#advance();
                return this.#node('NameRef', at, at, { name });
            }
            case K.LPAREN: return this.#lambdaOrGroup();
            case K.LBRACE: return this.#listOrAnonymousRecord();
            case K.KW_MATCH: return this.#matchExpr();
            case K.KW_SELECT: return this.#selectExpr();
            case K.WILDCARD:
                this.#report('P004', 'the wildcard is not an expression');
                throw ABORT;
            default:
                this.#report('P003', 'expected an expression but found ' + this.#describe());
                throw ABORT;
        }
    }

    #lambdaOrGroup() {
        const first = this.#cur;
        const head = this.#lambdaHead();
        if (head !== null) {
            const body = this.#expr();
            return this.#node('Lambda', first, first, { params: head.names, paramAts: head.ats, body });
        }
        this.#expect(K.LPAREN, "expected '('");
        const inner = this.#expr();
        this.#expect(K.RPAREN, "expected ')' to close grouped expression");
        // The node takes the parentheses into its range, so the range of every enclosing node is balanced; 'at' keeps naming the position the compiler reports.
        return Object.freeze({ ...inner, first, last: this.#prev });
    }

    /** Scans a lambda head at the current '(': zero or more identifiers, ')', '->'. Returns the parameters with the cursor past the arrow, or null with the cursor restored. The scan reports nothing, so it needs no speculation frame. */
    #lambdaHead() {
        const save = this.#cur;
        const savePrev = this.#prev;
        const names = [];
        const ats = [];
        this.#advance();
        let wellFormed = true;
        if (this.#at(K.IDENT)) {
            names.push(this.#lexeme(this.#cur));
            ats.push(this.#cur);
            this.#advance();
            while (this.#eat(K.COMMA)) {
                if (!this.#at(K.IDENT)) {
                    wellFormed = false;
                    break;
                }
                names.push(this.#lexeme(this.#cur));
                ats.push(this.#cur);
                this.#advance();
            }
        }
        if (wellFormed && this.#eat(K.RPAREN) && this.#eat(K.ARROW)) {
            return { names, ats };
        }
        this.#cur = save;
        this.#prev = savePrev;
        return null;
    }

    #listOrAnonymousRecord() {
        const first = this.#cur;
        this.#advance();
        // Anonymous record: the body opens with ".name =", where the name may be a keyword, matching the record-body field grammar.
        const next = this.#kindAt(this.#cur + 1);
        if (this.#at(K.DOT) && (next === K.IDENT || KEYWORD_KINDS.has(next)) && this.#kindAt(this.#cur + 2) === K.ASSIGN) {
            const fields = this.#recordBody();
            return this.#node('RecordLit', first, first, { target: null, fields });
        }
        const items = [];
        if (!this.#at(K.RBRACE)) {
            items.push(this.#expr());
            while (this.#eat(K.COMMA)) {
                if (this.#at(K.RBRACE)) {
                    break;
                }
                items.push(this.#expr());
            }
        }
        this.#expect(K.RBRACE, "expected '}' to close list literal");
        return this.#node('ListLit', first, first, { items });
    }

    /** Parses record fields up to and including the closing brace. */
    #recordBody() {
        const fields = [];
        const seen = new Set();
        while (!this.#at(K.RBRACE) && !this.#at(K.EOF)) {
            const first = this.#cur;
            this.#expect(K.DOT, "expected '.' to begin a field initializer");
            const nameAt = this.#nameLike('field name');
            const name = this.#lexeme(nameAt);
            this.#expectAssign();
            const value = this.#expr();
            if (seen.has(name)) {
                this.#report('P010', "duplicate field initializer '." + name + "'", this.#between(first, nameAt));
            }
            seen.add(name);
            fields.push(this.#node('FieldInit', first, first, { name, nameAt, value }));
            if (!this.#eat(K.COMMA)) {
                break;
            }
        }
        this.#expect(K.RBRACE, "expected '}' to close record body");
        return fields;
    }

    #matchExpr() {
        const first = this.#cur;
        this.#expect(K.KW_MATCH, "expected 'match'");
        this.#expect(K.LPAREN, "expected '(' after 'match'");
        const subject = this.#expr();
        this.#expect(K.RPAREN, "expected ')' after match subject");
        this.#expect(K.LBRACE, "expected '{' to open match arms");
        const arms = [];
        while (!this.#at(K.RBRACE) && !this.#at(K.EOF)) {
            const armFirst = this.#cur;
            const pattern = this.#pattern();
            let guard = null;
            if (this.#eat(K.KW_WHERE)) {
                guard = this.#expr();
            }
            this.#expect(K.FATARROW, "expected '=>' in match arm");
            const body = this.#expr();
            arms.push(this.#node('Arm', armFirst, armFirst, { pattern, guard, body }));
            if (!this.#eat(K.COMMA)) {
                break;
            }
        }
        this.#expect(K.RBRACE, "expected '}' to close match");
        return this.#node('Match', first, first, { subject, arms });
    }

    #selectExpr() {
        const first = this.#cur;
        this.#expect(K.KW_SELECT, "expected 'select'");
        this.#expect(K.LBRACE, "expected '{' after 'select'");
        const branches = [];
        let otherwise = null;
        let otherwiseAt = -1;
        while (!this.#at(K.RBRACE) && !this.#at(K.EOF)) {
            const branchFirst = this.#cur;
            if (this.#eat(K.KW_OTHERWISE)) {
                this.#expect(K.FATARROW, "expected '=>' after 'otherwise'");
                otherwise = this.#expr();
                otherwiseAt = branchFirst;
                this.#eat(K.COMMA);
                if (!this.#at(K.RBRACE)) {
                    this.#report('P018', "'otherwise' must be the final branch of a select", this.#t.span(branchFirst));
                    throw ABORT;
                }
                break;
            }
            const cond = this.#expr();
            this.#expect(K.FATARROW, "expected '=>' in select branch");
            const body = this.#expr();
            branches.push(this.#node('Branch', branchFirst, branchFirst, { cond, body }));
            if (!this.#eat(K.COMMA)) {
                break;
            }
        }
        this.#expect(K.RBRACE, "expected '}' to close select");
        if (otherwise === null) {
            this.#report('P019', "select requires an 'otherwise' branch", this.#t.span(first));
            throw ABORT;
        }
        if (branches.length === 0) {
            this.#report('P014', 'select requires at least one conditional branch', this.#t.span(first));
            throw ABORT;
        }
        return this.#node('Select', first, first, { branches, otherwise, otherwiseAt });
    }

    #pattern() {
        const first = this.#cur;
        if (this.#at(K.INT)) {
            const lo = this.#t.intValue(first);
            this.#advance();
            if (this.#eat(K.DOTDOT)) {
                if (!this.#at(K.INT)) {
                    this.#report('P008', "expected an integer after '..'");
                    throw ABORT;
                }
                const hi = this.#t.intValue(this.#cur);
                this.#advance();
                return this.#node('RangePat', first, first, { lo, hi });
            }
            return this.#node('IntPat', first, first, { value: lo });
        }
        if (this.#at(K.WILDCARD)) {
            this.#advance();
            return this.#node('WildPat', first, first, {});
        }
        if (this.#at(K.IDENT)) {
            const segmentAts = [first];
            this.#advance();
            while (this.#eat(K.COLONCOLON)) {
                segmentAts.push(this.#ident('path segment'));
            }
            return this.#node('PathPat', first, first, { segments: segmentAts.map((at) => this.#lexeme(at)), segmentAts });
        }
        this.#report('P008', "expected a pattern: integer, range, path, or '_'");
        throw ABORT;
    }

    // ------------------------------------------------------------------
    // Recovery and token machinery
    // ------------------------------------------------------------------

    #syncTopLevel() {
        const entered = this.#cur;
        while (!this.#at(K.EOF)) {
            // The token the declaration failed on is skipped even when it is a declaration keyword, so recovery always makes progress.
            if (DECLARATION_KINDS.has(this.#kind()) && this.#cur !== entered) {
                return;
            }
            this.#advance();
        }
    }

    /** Builds a node that ends at the last consumed token. */
    #node(kind, first, at, fields) {
        return Object.freeze({ kind, first, last: Math.max(first, this.#prev), at, ...fields });
    }

    #requireDepth() {
        if (this.#nesting > MAX_NESTING) {
            this.#report('A001', 'nesting exceeds ' + MAX_NESTING + ' levels');
            throw ABORT;
        }
    }

    /** Consumes an identifier and returns its token index. */
    #ident(what) {
        if (this.#at(K.IDENT)) {
            const at = this.#cur;
            this.#advance();
            return at;
        }
        this.#report('P001', 'expected ' + what + ' but found ' + this.#describe());
        throw ABORT;
    }

    /** Consumes a name in a position where only a name can appear, admitting keywords as ordinary identifiers: record field names, member-access names, and schema field names are fixed by the preceding token. Returns the token index. */
    #nameLike(what) {
        if (this.#at(K.IDENT) || KEYWORD_KINDS.has(this.#kind())) {
            const at = this.#cur;
            this.#advance();
            return at;
        }
        this.#report('P001', 'expected ' + what + ' but found ' + this.#describe());
        throw ABORT;
    }

    #expect(kind, message) {
        if (this.#at(kind)) {
            this.#advance();
            return;
        }
        this.#report('P001', message + ' but found ' + this.#describe());
        throw ABORT;
    }

    /** Consumes '=', honouring a pending half of a split '>='. */
    #expectAssign() {
        if (this.#pendingAssign) {
            this.#pendingAssign = false;
            return;
        }
        this.#expect(K.ASSIGN, "expected '='");
    }

    /** Consumes the closing '>' of an angle-bracketed list, splitting '>='. */
    #expectCloseAngle() {
        if (this.#at(K.GT)) {
            this.#advance();
            return;
        }
        if (this.#at(K.GE)) {
            this.#pendingAssign = true;
            this.#advance();
            return;
        }
        this.#report('P001', "expected '>' but found " + this.#describe());
        throw ABORT;
    }

    /** Reports an error unless a speculation frame is open. Without a span the current token is the offending construct. */
    #report(code, message, at) {
        if (this.#speculation === 0) {
            this.#diags.error(code, at ?? this.#t.span(this.#cur), message);
        }
    }

    #between(first, last) {
        return span(this.#t.line(first), this.#t.column(first), this.#t.endLine(last), this.#t.endColumn(last));
    }

    #eat(kind) {
        if (this.#at(kind)) {
            this.#advance();
            return true;
        }
        return false;
    }

    #at(kind) {
        return this.#t.kind(this.#cur) === kind;
    }

    /** Reports whether the current token is an identifier spelling a contextual word. */
    #atWord(word) {
        return this.#at(K.IDENT) && this.#lexeme(this.#cur) === word;
    }

    #eatWord(word) {
        if (this.#atWord(word)) {
            this.#advance();
            return true;
        }
        return false;
    }

    #kind() {
        return this.#t.kind(this.#cur);
    }

    #kindAt(i) {
        return i < this.#t.size ? this.#t.kind(i) : K.EOF;
    }

    #lexeme(i) {
        return this.#t.lexeme(i);
    }

    #advance() {
        this.#prev = this.#cur;
        if (this.#cur < this.#t.size - 1) {
            this.#cur++;
        }
    }

    #describe() {
        switch (this.#kind()) {
            case K.EOF: return 'end of input';
            case K.ERROR: return 'invalid token';
            default: return "'" + this.#lexeme(this.#cur) + "'";
        }
    }
}

/**
 * Parses one compilation unit.
 *
 * @param {import('./tokens').TokenBuffer} tokens the terminated token buffer
 * @param {import('./diagnostics').Diagnostics} diagnostics the sink receiving syntax diagnostics
 * @returns {Array<object>} the successfully parsed declaration nodes, in source order
 */
function parse(tokens, diagnostics) {
    return new Parser(tokens, diagnostics).unit();
}

module.exports = { parse, MAX_NESTING };