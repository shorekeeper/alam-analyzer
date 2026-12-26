'use strict';

// Exercises type and effect checking: every diagnostic code of the checker, the independence of the parts of a declaration, units with imports, and the nesting bound.

const test = require('node:test');
const assert = require('node:assert/strict');

const { analyze } = require('../src/lang/analyze');
const { render } = require('../src/lang/diagnostics');

const codes = (source) => analyze(source).diagnostics.map((d) => d.code);
const accepts = (source) => assert.deepEqual(analyze(source).diagnostics.map(render), [], source);

const SANCTION = 'Sanction { .target = e.subject, .layout = "", .cite = { P.2.1 }, .measure = Measure::WARN, .duration = Duration::Permanent, '
    + '.escalation = Escalation::None, .annotations = { Annotation::Notify("staff") }, .attribution = Attribution::System, '
    + '.dry_run = DryRun::InheritSafety }';

function rule(parts) {
    const trigger = parts.trigger ?? 'Trigger::Atomic';
    const guard = parts.guard ?? 'Guard::Always';
    const verdict = parts.verdict ?? '(e) -> ' + SANCTION;
    return 'rule<Chat> r { condition { trigger = ' + trigger + '; guard = ' + guard + '; } => verdict = ' + verdict + '; } automaton a { use r; }';
}

const ROW = 'schema Row { Text key; } transform<Row -> Row> same = (r) -> r; matrix<Row> rows { } ';

test('E003: intrinsic operands and results', () => {
    accepts('const Text t = concat(lower("AB"), text(3));');
    assert.deepEqual(codes('const Text t = concat(1, "b");'), ['E003']);
    accepts('const Int n = 7 % 3;');
    assert.deepEqual(codes('const Real n = 7.0 % 3.0;'), ['E003']);
    accepts('const Int[] xs = map({1, 2}, (x) -> x * 2); const Text[] ys = map({1, 2}, (x) -> text(x));');
    assert.deepEqual(codes('const Text[] zs = map({1, 2}, (x) -> x * 2);'), ['E003']);
    accepts('const Int[] xs = filter({1, 2, 3}, (x) -> x > 1); const Bool b = any({1, 2}, (x) -> x == 2);');
    assert.deepEqual(codes('const Bool b = all({1, 2}, (x) -> x);'), ['E003']);
    assert.deepEqual(codes('const Bool c = contains({1, 2}, "x");'), ['E003']);
    assert.deepEqual(codes('const Int x = (a) -> a;'), ['E003']);
});

test('E041: intrinsics are defined over small type families', () => {
    accepts('const Int a = length("abc"); const Int b = length({1, 2}); const Bool c = contains("abc", "b");');
    assert.deepEqual(codes('const Int c = length(3);'), ['E041']);
    accepts('const Text a = text(36h); const Text b = text(Measure::MUTE);');
    assert.deepEqual(codes('const Text c = text({1});'), ['E041']);
    accepts('const Duration d = min(1h, 2h); const Int n = abs(-3);');
    assert.deepEqual(codes('const Text t = min("a", "b");'), ['E041']);
    assert.deepEqual(codes('const Int n = length(filter(1, (x) -> true));'), ['E041']);
});

test('E019 and E032: no implicit conversion between operand types', () => {
    accepts('const Real r = to_real(3) * 0.5; const Int i = round(2.5); const Duration d = 2 * 1h + 30m;');
    assert.deepEqual(codes('const Real r = 1 + 2.0;'), ['E019']);
    assert.deepEqual(codes('const Bool b = "a" < "b";'), ['E019']);
    assert.deepEqual(codes('const Duration d = 1h * 2h;'), ['E019']);
    assert.deepEqual(codes('const Int n = -"a";'), ['E019']);
    assert.deepEqual(codes('const Bool b = 1 == "a";'), ['E032']);
});

test('E043: a literal pattern with a fault every dialect rejects', () => {
    assert.deepEqual(codes('const Bool b = "a" ~ "(";'), ['E043']);
    assert.deepEqual(codes('const Bool b = "a" ~ "a)";'), ['E043']);
    assert.deepEqual(codes('const Bool b = "a" ~ "[a-z";'), ['E043']);
    assert.equal(render(analyze('const Bool b = "a" ~ "*a";').diagnostics[0]), "E043 1:22: invalid text pattern: Dangling meta character '*'");
    accepts('const Bool b = "a" ~ "(a|b)+[0-9]";');
});

test('E003: select unifies its branches and takes boolean conditions', () => {
    accepts('const Int n = select { true => 1, otherwise => 2 };');
    assert.deepEqual(codes('const Int n = select { true => 1, otherwise => "x" };'), ['E003']);
    assert.deepEqual(codes('const Int n = select { 1 => 1, otherwise => 2 };'), ['E003']);
});

test('E010 to E013: match totality and reachability', () => {
    const over = (arms) => codes('const Int n = 1; const Int m = match (n) { ' + arms + ' };');
    assert.deepEqual(over('_ where n > 0 => 1'), ['E011']);
    assert.deepEqual(over('_ where n > 0 => 1, _ => 0'), []);
    assert.deepEqual(over('1 => 1, 1 where n > 0 => 2, _ => 0'), ['E012']);
    assert.deepEqual(over('_ => 0, 1 => 1'), ['E012']);
    assert.deepEqual(over('1 where n => 1, _ => 0'), ['E003']);
    assert.deepEqual(over('3..1 => 1, _ => 0'), ['E013']);
    assert.deepEqual(over('Measure::WARN => 1, _ => 0'), ['E013']);
    assert.deepEqual(codes('const Text s = "a"; const Int x = match (s) { _ => 1 };'), ['E010']);
    assert.deepEqual(codes('const Measure m = Measure::WARN; const Int x = match (m) { Measure::WARN => 1 };'), ['E011']);
    assert.deepEqual(codes('const Measure m = Measure::WARN; const Int x = match (m) { 1 => 1, _ => 0 };'), ['E013']);
});

test('E004, E005, E006: constructions', () => {
    assert.deepEqual(codes('const Layout l = Layout { .nope = 1 };'), ['E004']);
    assert.deepEqual(codes('const Trigger t = Trigger::Cooled { };'), ['E005']);
    assert.deepEqual(codes('const Int x = { .a = 1 };'), ['E006']);
    accepts('const Trigger t = Trigger::Cooled { .every = 30s }; const Trigger u = Trigger::Cooled(30s);');
    accepts('schema Row { Text key; Int n; } const Row r = { .key = "k", .n = 1 }; const Row s = r with { .n = 2 };');
    assert.deepEqual(codes('schema Row { Text key; } const Row r = Row { .key = "k" }; const Row s = r with { .nope = 1 };'), ['E004']);
});

test('E008, E033, E035, E036, E037: applications and values', () => {
    assert.deepEqual(codes('const Annotation a = Annotation::Notify("a", "b");'), ['E008']);
    assert.deepEqual(codes(ROW + 'const Row x = same();'), ['E008']);
    assert.deepEqual(codes('const Text t = concat("a");'), ['E008']);
    assert.deepEqual(codes('const Int n = length({});'), ['E033']);
    assert.deepEqual(codes('const Annotation a = Annotation::Notify;'), ['E035']);
    assert.deepEqual(codes('const Int n = length;'), ['E036']);
    assert.deepEqual(codes(ROW + 'const Int x = Row;'), ['E036']);
    assert.deepEqual(codes('const Int a = 1; const Int x = a(2);'), ['E037']);
});

test('E008 on a matrix row does not end the matrix', () => {
    assert.deepEqual(codes('schema Row { Text key; } matrix<Row> rows { row("a", 1); row(2); row("b"); }'), ['E008', 'E003']);
});

test('E009, E015, E016, E023: lambdas, members, composition, expansion', () => {
    assert.deepEqual(codes('const Int x = y where { y = (a) -> a };'), ['E009']);
    assert.deepEqual(codes('schema Row { Text key; } transform<Row -> Row> f = (r) -> r with { .key = r.nope };'), ['E015']);
    assert.deepEqual(codes('const Int n = 1; const Int m = n.x;'), ['E015']);
    assert.deepEqual(codes(ROW + 'transform<Int -> Int> g = (n) -> n; expand same.g(rows);'), ['E016']);
    assert.deepEqual(codes(ROW + 'expand same(rows);'), ['E023']);
    assert.deepEqual(codes(ROW + 'expand same;'), ['P007', 'E023']);
});

test('E017, E018, E042: templates and specialisations', () => {
    const primary = 'template<Int N> guard g = (e) -> N > 0; ';
    assert.deepEqual(codes(primary + 'const Int x = g;'), ['E017']);
    assert.deepEqual(codes(primary + 'template<> verdict g<1> = (e) -> e;'), ['E017']);
    assert.deepEqual(codes(primary + 'template<> guard g<1, 2> = (e) -> true;'), ['E018']);
    assert.deepEqual(codes(primary + 'template<> guard g<"a"> = (e) -> true;'), ['E003']);
    assert.deepEqual(codes(primary + rule({ guard: '(e) -> g<1, 2>(e)' })), ['E008']);
    accepts('template<Duration D> guard g = (e) -> false; template<> guard g<1d..7d> = (e) -> true;');
    assert.deepEqual(codes('template<Text T> guard g = (e) -> false; template<> guard g<"a".."b"> = (e) -> true;'), ['E042']);
});

test('E007: a query is admitted in a guard and nowhere else', () => {
    accepts(rule({ guard: '(e) -> now() > 0 && !is_staff(e.subject) && p >= 1 where { p = precedent(e.subject, P.2.1) }' }));
    assert.deepEqual(codes(rule({ verdict: '(e) -> select { is_staff(e.subject) => ' + SANCTION + ', otherwise => ' + SANCTION + ' }' })), ['E007']);
    assert.deepEqual(codes('const Int n = 1; const Int m = m where { m = now() };'), ['E007']);
    accepts('template<Int N> guard g = (e) -> precedent(e.subject, P.2.1) > N; ' + rule({ guard: '(e) -> g<1>(e)' }));
});

test('events expose their own fields and the common ones', () => {
    accepts(rule({ guard: '(e) -> e.length > 3 && e.subject_name != "" && lower(e.message) ~ "a+"' }));
    assert.deepEqual(codes(rule({ guard: '(e) -> e.pages > 1' })), ['E015']);
    assert.deepEqual(codes('template<Int N> guard g = (e) -> e.length > N;'), ['E015']);
});

test('the parts of a rule are checked independently', () => {
    assert.deepEqual(codes(rule({ trigger: '1', guard: '(e) -> 2', verdict: '(e) -> 3' })), ['E003', 'E003', 'E003']);
    assert.deepEqual(codes(rule({ guard: '(a, b) -> true' })), ['E008']);
});

test('sequence steps are typed by their own events', () => {
    accepts('rule<Login, Chat> r { condition { trigger = Trigger::Sequence { .within = 1m, .group_by = GroupBy::Field("ip"), .steps = { '
        + 'Step<Login> { .guard = (l) -> l.ip != "" }, Step<Chat> { .guard = (c) -> c.length > 1 } } }; guard = (l, c) -> is_online(c.subject); } '
        + '=> verdict = (l, c) -> ' + SANCTION.replace('e.subject', 'c.subject') + '; } automaton a { use r; }');
    assert.deepEqual(codes(rule({ trigger: 'Trigger::Sequence { .within = 1m, .group_by = GroupBy::Subject, .steps = { Step<Login> { .guard = (l) -> l.length > 1 } } }' })), ['E015']);
});

test('a unit with an import checks what it can decide by itself', () => {
    assert.deepEqual(codes('import "lib/a.alam"; const Foo x = 1; const Int y = imported + 1; const Int z = 1 + "a";'), ['E019']);
    assert.deepEqual(codes('import "lib/a.alam"; schema Row { Foo f; } transform<Row -> Row> t = (r) -> r with { .f = r.f };'), []);
});

test('a fault name resolution reported is not reported twice', () => {
    assert.deepEqual(codes('const Int x = nope + 1;'), ['E001']);
    assert.deepEqual(codes('const Measure m = Measure::NOPE;'), ['E001']);
    assert.deepEqual(codes('const Int n = a where { a = 1, a = 2 };'), ['P016', 'E014']);
});

test('diagnostics start where the compiler reports them', () => {
    const [mismatch] = analyze('const Int x = 1 + "a";').diagnostics;
    assert.equal(render(mismatch), "E019 1:17: the operator is not defined between Int and Text");
    assert.deepEqual([mismatch.endLine, mismatch.endColumn], [1, 22]);
    const [missing] = analyze('const Layout l = Layout {\n  .key = "k"\n};').diagnostics;
    assert.deepEqual([missing.code, missing.line, missing.column, missing.endLine, missing.endColumn], ['E005', 1, 25, 1, 26]);
});