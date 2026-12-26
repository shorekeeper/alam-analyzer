'use strict';

/**
 * Syntactic grammar of the ALAM definition language as data, and the mapping from syntax nodes to its productions.
 *
 * The productions describe what the parser accepts and are the text editor features quote. Lowercase names are productions of this table; uppercase names are token classes of the lexical grammar. The test suite holds the table closed: every production a right-hand side names is defined, and every node kind the parser builds maps to a defined production.
 *
 * The module does not depend on the editor API.
 */

/** Productions by name, in reading order. */
const PRODUCTIONS = Object.freeze({
    'unit': '{ decl } EOF',
    'decl': 'import-decl | const-decl | schema-decl | matrix-decl | transform-decl | expand-decl | template-decl | template-spec | rule-decl | automaton-decl',
    'import-decl': '"import" TEXT ";"',
    'const-decl': '"const" type IDENT "=" expr ";"',
    'schema-decl': '"schema" IDENT "{" { schema-field } "}"',
    'schema-field': 'type field-name ";"',
    'matrix-decl': '"matrix" "<" type ">" IDENT "{" { matrix-row } "}"',
    'matrix-row': '"row" "(" [ expr { "," expr } ] ")" ";"',
    'transform-decl': '"transform" "<" type "->" type ">" IDENT "=" expr ";"',
    'expand-decl': '"expand" expr ";"',
    'template-decl': '"template" "<" template-param { "," template-param } ">" [ where-block ] template-kind IDENT "=" expr ";"',
    'template-param': 'type IDENT',
    'where-block': '"where" "{" expr ";" { expr ";" } "}"',
    'template-kind': '"verdict" | "guard"',
    'template-spec': '"template" "<" ">" template-kind IDENT "<" spec-arg { "," spec-arg } ">" "=" expr ";"',
    'spec-arg': '"_" | add-expr [ ".." add-expr ]',
    'rule-decl': '"rule" "<" IDENT { "," IDENT } ">" IDENT [ "exclusive" ] "{" "condition" "{" "trigger" "=" expr ";" "guard" "=" expr ";" "}" "=>" "verdict" "=" expr ";" "}"',
    'automaton-decl': '"automaton" IDENT [ ":" IDENT ] "{" { auto-item ";" } "}"',
    'auto-item': 'priority-item | use-item | override-item',
    'priority-item': '"priority" [ "-" ] INT',
    'use-item': '"use" IDENT',
    'override-item': '"override" "<" IDENT ">" "use" IDENT',
    'type': 'IDENT [ "<" type { "," type } ">" ] { "[" "]" }',
    'expr': 'or-expr { binding-block }',
    'binding-block': '"where" "{" binding { "," binding } [ "," ] "}"',
    'binding': 'IDENT "=" expr',
    'or-expr': 'and-expr { "||" and-expr }',
    'and-expr': 'eq-expr { "&&" eq-expr }',
    'eq-expr': 'rel-expr { ( "==" | "!=" ) rel-expr }',
    'rel-expr': 'add-expr { ( "<" | ">" | "<=" | ">=" | "~" ) add-expr }',
    'add-expr': 'mul-expr { ( "+" | "-" ) mul-expr }',
    'mul-expr': 'unary { ( "*" | "/" | "%" ) unary }',
    'unary': '( "!" | "-" ) unary | postfix',
    'postfix': 'primary { call | member | path-seg | construct | inst-args | update }',
    'call': '"(" [ expr { "," expr } ] ")"',
    'member': '"." field-name',
    'path-seg': '"::" IDENT',
    'construct': '"{" record-body "}"',
    'inst-args': '"<" add-expr { "," add-expr } ">"',
    'update': '"with" "{" record-body "}"',
    'record-body': '[ field { "," field } [ "," ] ]',
    'field': '"." field-name "=" expr',
    'field-name': 'IDENT | KEYWORD',
    'primary': 'INT | REAL | DURATION | TEXT | RULE-ID | "true" | "false" | IDENT | lambda | group | list | record | match-expr | select-expr',
    'group': '"(" expr ")"',
    'lambda': '"(" [ IDENT { "," IDENT } ] ")" "->" expr',
    'list': '"{" [ expr { "," expr } [ "," ] ] "}"',
    'record': '"{" field { "," field } [ "," ] "}"',
    'match-expr': '"match" "(" expr ")" "{" [ arm { "," arm } [ "," ] ] "}"',
    'arm': 'pattern [ "where" expr ] "=>" expr',
    'pattern': 'INT [ ".." INT ] | "_" | IDENT { "::" IDENT }',
    'select-expr': '"select" "{" branch { "," branch } [ "," ] "otherwise" "=>" expr [ "," ] "}"',
    'branch': 'expr "=>" expr',
});

/** Production of each node kind whose production does not depend on the node's content. */
const KIND_PRODUCTION = Object.freeze({
    Import: 'import-decl', Const: 'const-decl', Schema: 'schema-decl', SchemaField: 'schema-field', Matrix: 'matrix-decl',
    MatrixRow: 'matrix-row', Transform: 'transform-decl', Expand: 'expand-decl', Template: 'template-decl',
    TemplateParam: 'template-param', TemplateSpec: 'template-spec', AnySpec: 'spec-arg', GivenSpec: 'spec-arg', RangeSpec: 'spec-arg',
    Rule: 'rule-decl', Automaton: 'automaton-decl', Priority: 'priority-item', Use: 'use-item', Override: 'override-item',
    NamedType: 'type', ArrayType: 'type',
    IntLit: 'primary', RealLit: 'primary', BoolLit: 'primary', DurLit: 'primary', TextLit: 'primary', RuleLit: 'primary',
    NameRef: 'primary', PathRef: 'path-seg', Member: 'member', Call: 'call', Instantiate: 'inst-args', ListLit: 'list',
    Lambda: 'lambda', Match: 'match-expr', Arm: 'arm', IntPat: 'pattern', RangePat: 'pattern', PathPat: 'pattern', WildPat: 'pattern',
    Select: 'select-expr', Branch: 'branch', Where: 'binding-block', Binding: 'binding', Unary: 'unary', With: 'update',
    FieldInit: 'field',
});

/** Production of a binary operation by operator. */
const BINARY_PRODUCTION = Object.freeze({
    OR: 'or-expr', AND: 'and-expr', EQ: 'eq-expr', NE: 'eq-expr', LT: 'rel-expr', GT: 'rel-expr', LE: 'rel-expr', GE: 'rel-expr',
    MATCHES: 'rel-expr', ADD: 'add-expr', SUB: 'add-expr', MUL: 'mul-expr', DIV: 'mul-expr', MOD: 'mul-expr',
});

/** Production a declaration keyword opens, by token class name. It names the production of a declaration the parser abandoned. */
const DECLARATION_KEYWORDS = Object.freeze({
    KW_IMPORT: 'import-decl', KW_CONST: 'const-decl', KW_SCHEMA: 'schema-decl', KW_MATRIX: 'matrix-decl',
    KW_TRANSFORM: 'transform-decl', KW_EXPAND: 'expand-decl', KW_TEMPLATE: 'template-decl', KW_RULE: 'rule-decl',
    KW_AUTOMATON: 'automaton-decl',
});

/**
 * Returns the production a syntax node is an instance of.
 *
 * @param {object} node a node built by the parser
 * @returns {string} the production name
 */
function productionOf(node) {
    if (node.kind === 'Binary') {
        return BINARY_PRODUCTION[node.op];
    }
    if (node.kind === 'RecordLit') {
        return node.target === null ? 'record' : 'construct';
    }
    return KIND_PRODUCTION[node.kind];
}

/**
 * Renders one production as a line of EBNF.
 *
 * @param {string} name a production name of {@link PRODUCTIONS}
 * @returns {string} the line 'name = right-hand side ;'
 */
function render(name) {
    return name + ' = ' + PRODUCTIONS[name] + ' ;';
}

module.exports = { PRODUCTIONS, DECLARATION_KEYWORDS, productionOf, render };