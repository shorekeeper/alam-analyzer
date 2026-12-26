<p align="center">
  <img src="assets/logo.svg" alt="ALAM Analyzer" width="860">
</p>

<h1 align="center">ALAM Analyzer</h1>

<p align="center">
  <strong>VS Code 1.85+</strong> | <strong>JavaScript (CommonJS)</strong> | <strong>No runtime dependencies</strong> | <strong>Version 0.1.0</strong>
</p>

ALAM Analyzer is a Visual Studio Code extension for ALAM, the automaton definition language of Minutiae Enforcement. It mirrors the compiler of the plugin in plain JavaScript and runs inside the extension host. There is no language server, no TypeScript, no bundler and no npm dependency.

The extension reports the diagnostics the server would report when it loads a unit, under the same codes and at the same positions, and adds the navigation, completion and inspection features of a language extension. On top of that it previews what the server does with a definition: the command a sanction materialises to, the term a layout supplies, the template body an instantiation selects, the order in which rules are offered an event, and the permissions the system actor needs.

## Features

- **Diagnostics:** lexing, parsing, imports, name resolution, type and effect checking, compile-time evaluation, verification of sanction descriptors and binding against layouts, for every `.alam` file of the workspace, open or not.
- **Quick fixes:** six fixes that leave a unit without a new error.
- **Navigation:** definition, references, rename, occurrence and frame highlighting, workspace symbols, type and call hierarchies. References and rename cross unit borders.
- **Data files:** rules, layouts and policy are read from `rules.yml`, `layouts.yml` and `config.yml`; a cited rule and a layout key lead into those files.
- **Completion and signatures:** members, field initialisers, constructor paths, events, types, names in scope, declaration skeletons, and signature help read from tokens.
- **Hover:** symbol, type, cited rule, static value of a sanction field, grammar production, token, node, path, the outcomes of a rule, and the command surface of a sanction.
- **Inline annotations:** types of local names, schema fields of matrix cells, computed constants, values a layout supplies, selected template bodies, parameter names, and answers to `// ^?` queries.
- **Code lenses:** reference totals, automaton membership and arming, dispatch standing, needed permissions, and a simulation command.
- **Emphasis:** measures by severity, durations by span, fields a layout decides, the effect of `exclusive`, and evaluation phases.
- **Expansion:** a template instance or an `expand` declaration rendered into a separate document.
- **Server comparison:** the compiler of the plugin run over a unit and compared with the analyzer.
- **Localisation:** English, Russian and Ukrainian interface strings.

Formatting, refactoring actions and a full YAML reader are not implemented. Hierarchies are limited to one unit. A parameter of an imported template is renamed only in its own file.

## Requirements and installation

| Component | Use |
|---|---|
| Visual Studio Code 1.85 or newer | Host of the extension |
| PowerShell 7 | The install script |
| Node.js | Syntax checks and tests during installation; optional |
| JDK 21 and the Gradle build of the plugin | The server comparison only |

The extension directory lies at the root of the Minutiae Enforcement repository. It is built and installed by one script:

```powershell
pwsh .\alam-analyzer\tools\install.ps1
pwsh .\alam-analyzer\tools\install.ps1 -Reload Restart
pwsh .\alam-analyzer\tools\install.ps1 -CodeCommand code-insiders
```

| Stage | Work |
|---|---|
| check | Manifest fields, contributed paths, JSON validity, localisation placeholders, `node --check`, `node --test` |
| package | `build\<name>-<version>.vsix` with `integrity.json`; the archive is read back and compared entry by entry |
| install | `<CodeCommand> --install-extension <vsix> --force` |
| verify | The extension is listed under its version and every installed file matches its packaged hash |
| reload | A signal file tells running windows of another build to reload, or the editor is restarted |
| liveness | Waits until no live host reports another build |

A failed stage stops the script. `-SkipTests` omits the tests, `-ExtensionsDir` names a non-default extensions directory. The package is a whitelist: tests, tools and build output never enter it.

Running hosts publish a record under `~/.alam-analyzer/hosts` and watch `~/.alam-analyzer/reload.signal`. A host reacts only to a change it observes while running, so a window cannot enter a reload cycle. An extension that runs from its source tree stays out of the protocol.

The extension activates when the first ALAM document opens. Until then no diagnostics are published.

## Layout

| Path | Contents |
|---|---|
| `src/lang/` | The analyzer and every feature computation. No module imports `vscode`; all are covered by `node --test` |
| `src/*.js` | Adapters to the editor API: coordinates, labels, registrations |
| `src/language.js` | Closed vocabulary of the language, shared with the TextMate grammar |
| `syntaxes/` | TextMate grammar |
| `l10n/`, `package.nls*.json` | Interface strings and manifest strings |
| `test/` | Tests of `src/lang` and of the manifest |
| `tools/install.ps1` | Build, installation and verification |

## Analysis

`analyze(text, context)` is a pure function of a source text and its context. It is total: no input makes it throw.

```text
lexer -> parser -> imports -> resolve -> check -> evaluate -> verify -> cite -> binding
```

The phases share one diagnostic collection and are gated as the compiler gates them:

- evaluation runs only over a unit without an error whose every part was type-checked to its end;
- verification runs only when evaluation added no error;
- binding against layouts runs only over a unit without an error.

| Context member | Meaning |
|---|---|
| `origin` | Path of the unit relative to the definitions directory |
| `load` | Reads an imported source by path |
| `rules` | The rule registry |
| `policy` | Grants of the system actor, annotation relationships, arming |
| `layouts`, `siblings` | Definitions of the layout file, and the layouts the other units stamp |
| `files` | Paths of the rule and layout files and the line of every layout key |

Every member is optional. A check whose facts are absent is not made.

### Diagnostic codes

| Prefix | Phase |
|---|---|
| `L` | Lexing |
| `P` | Parsing |
| `I` | Imports |
| `E` | Name resolution, type and effect checking |
| `V` | Compile-time evaluation |
| `R` | Verification and layout binding |
| `W` | Warnings of any phase |
| `A` | The analyzer alone; the server reports no such code |

Each code has a page with its phase, meaning and resolution. The code of a problem in the Problems panel links to its page. The text of diagnostics and of the pages is English.

### Differences from the server

The analyzer aims at the diagnostics the server reports once the faults before them are removed. It differs in stated ways.

- **Independent parts.** The server stops a declaration at its first fault. The analyzer checks the trigger, guard and verdict of a rule, each matrix row and each template constraint independently, and resolves bodies in full.
- **Imports.** The server splices imported declarations into the importing unit. The analyzer analyses each imported source by itself and reports `A003` at the import when that source has errors.
- **Open units.** While an import is not linked without fault, an unknown name, type, template, rule or parent is left unreported, since the import may supply it.
- **Rule citations.** `R001` is reported where the server looks: in literals reachable from the bodies of the rules of a verified unit, and for a stamped layout. Any other unknown citation is `A004`, a warning.
- **Text patterns.** `E043` and `V015` are reported only for faults every pattern dialect rejects: an open group or class, an unmatched closing parenthesis, a dangling repetition sign. Their wording is not the server's.
- **Compile-time `~`.** A match is evaluated only when its pattern uses constructs Java and JavaScript read alike. Otherwise the declaration is skipped without a diagnostic, and so is everything that reads it.
- **Nesting.** `A001` and `A002` bound the nesting the analyzer follows (200 and 500 levels).
- **Positions.** The verifier of the server reports several findings without a position. The analyzer gives each a span.

That the portable pattern subset matches alike on both platforms is a claim of the analyzer; it has not been checked against the server.

## Workspace

### Directories

The **definitions directory** is the directory import paths are relative to. It is the configured one when the unit lies inside it, otherwise the nearest ancestor directory named `alam`, otherwise the directory of the unit.

The **data directory** holds the rule file, the layout file and the configuration. It is the configured one, or the first ancestor of the definitions directory, up to the workspace folder, whose rule file holds at least one rule. `ALAM: Set Data Directory` stores a choice in the workspace settings; it accepts a directory only when its `rules.yml` holds a rule.

The rule file and the layout file carry the names `config.yml` gives them under `rules.file` and `layouts.file`, and the default names otherwise.

### Files

- The live text of an open document takes precedence over its file, so an unsaved library or data file is seen as it is being edited.
- A file watcher drops a held text when its file changes. A directory outside the workspace folders is watched by itself from the first time a file of it is read.
- A document that closes has its file read again.
- YAML is read by a subset reader: block mappings and sequences, one-line flow collections, plain and quoted scalars, block scalars and comments. Anchors, aliases, tags and multi-line flow collections are not understood.

### Layouts

Layouts are assembled the way the plugin assembles them: the layout file first, then the definitions stamped by every unit of the definitions directory in order of file name, the first producer of a key prevailing. A definition the plugin would skip is skipped here, including one with an annotation token that violates the token grammar or the parameter schema of its annotation.

A missing layout (`R012`) is reported only while every unit of the directory evaluated without an error. Otherwise the layout may be stamped where the analysis cannot see.

## Diagnostics

Every `.alam` file of the workspace folders outside `alamAnalyzer.workspace.exclude` has its diagnostics published. The default pattern leaves out `build`, `out`, `target` and `node_modules`. An open document is always analysed.

- An open document is analysed from its live text, 150 ms after the last edit.
- A unit without an open document is analysed from its file under the same context.
- An edit of any unit, and a change of a data file or of the settings, analyses every unit again. Closed units are analysed in slices of 12 ms with a pause between them.
- A duplicate definition (`E014`) carries the position of the first one. A finding against a layout of the layout file carries the line of that layout. A temporal violation (`R006`) that arises on some branches names those branches.
- An unreachable match arm (`E012`) and a rule no automaton arms (`W003`) are shown faded.

## Quick fixes

A fix is decided by the code of a diagnostic and by the tree at its position, never by its message.

| Code | Fix |
|---|---|
| `E005` | Adds the missing fields of a construction, aligned with the fields present |
| `P019` | Adds an `otherwise` branch to a `select`; works from tokens, since the declaration did not parse |
| `E011` | Adds a wildcard arm to a `match`; over a sum of nullary constructors, alternatively one arm per constructor not covered |
| `E019` | Between `Int` and `Real`: wraps the `Int` operand in `to_real()`, or the `Real` operand in `round()` |
| `W003` | Adds `use <rule>;` to an automaton declared after the rule, one fix per automaton |
| `R013` | Adds `Annotation::Depart("")` to the annotation list, with the caret between the quotes |

Where a fix needs a value nobody stated, it uses one that is known to check. A missing field receives a well-typed expression or the fix is withheld: an `Account` is read through an event in scope, a `Rule` is the first rule of the registry. An added branch or arm repeats the body of the last one. After `R013` the diagnostic remains until a ground is typed.

## Navigation

- **Definition:** a use leads to its declaration, in the unit or in an imported source. An import path leads to its file. A rule identifier leads to its entry in the rule file. The layout key of a sanction leads to the layout file, to the expansion that stamps the layout, or to the unit that does. The template name of an instantiation leads to the specialisation it selects.
- **References:** constants, schemas, matrices, transforms, templates, rules and schema fields are found in every unit of the definitions directory, subdirectories included.
- **Rename:** the declaring unit and every importer are edited. The renamed texts are analysed again; every concerned unit must hold the same occurrences and report the same diagnostic codes, otherwise the rename is refused. It is also refused while a fault of a concerned unit can hide occurrences.
- **Highlights:** every occurrence of a name, or the keywords that frame a `select`, a `match`, a rule or an automaton.
- **Workspace symbols:** the named top-level declarations of every `.alam` file.
- **Hierarchies:** the derivation of automata as a type hierarchy; the instantiation of templates as a call hierarchy.

The walk of the definitions directory is bounded to a depth of 8 and to 2000 units. A walk that met a bound refuses a rename of a shared name.

## Completion and signature help

While a name is typed its declaration usually does not parse. Completion therefore analyses a patched text in which the word under the caret completes the construct. Proposals are ordered by proximity: local names, declarations of the unit, the built-in world.

Skeletons are offered for a rule, an automaton, `Sanction` and `Layout`. Fields of a sum with several nullary constructors, such as the measure, are choice stops.

Signature help reads tokens, not the tree. It covers intrinsics, built-in functions, constructors, transforms, matrix rows, template parameter lists and the application of a template instance.

## Hover

| Part | Shown for |
|---|---|
| Signature, kind, definition, reference count, documenting comment | A name |
| Outcomes table: layout, measure, duration and annotations per sanction | The name of a rule, in a verified unit |
| "Issued as": the command surface a sanction materialises to | `Sanction` or its opening brace, in a verified unit |
| Suppressed candidates | The word `exclusive` |
| Rule text and limitation period | A rule identifier |
| Static alternatives | The name of a field of a sanction literal |
| Type, decoded value, grammar production, token, node, path | Any token |

In the command surface a field with several alternatives is a group, and what depends on the event is a question mark. System attribution adds nothing there: the engine attributes such a sanction to its system actor by itself.

## Inline annotations

| Annotation | Position |
|---|---|
| Type of a lambda parameter or a binding | Behind the name |
| Schema field of a matrix cell | Before the cell |
| Value of a constant whose initialiser is not a literal | Behind the initialiser |
| Span or ladder a layout supplies | Behind `Duration::Permanent` and `Escalation::Steps` of a sanction under one layout |
| Selected template body | Behind the closing angle of an instantiation whose template has specialisations |
| Parameter name | Before each argument of a constructor or a template that takes two or more |
| Kind and name of a declaration | Behind the closing brace of a rule, automaton, schema or matrix of 12 lines or more |
| Answer to a query | Behind a `// ^?` comment |

A line holding nothing but a line comment with a caret and a question mark asks what stands above the caret on the nearest line that is no query. The answer names the type of the expression, the value of a constant, or the static alternatives of a sanction field.

The selection of a template body is decided only where every argument is a literal, a constructor or a constant of the unit.

## Code lenses

| Lens | Above | Content |
|---|---|---|
| References | Every declaration | Total of uses across units; opens the list |
| Rules | An automaton | Resolved membership through parents and overrides; a note when the configuration does not arm the automaton |
| Dispatch | An automaton of a planned unit | Its place among the candidates of each event; opens the full order |
| Permissions | A rule of a verified unit | The permission nodes its sanctions need, or those the system actor lacks |
| Simulation | A rule | A `/alam simulate` command; picking it copies the command |

Membership is read from the tree, so it is available in a unit with faults and for rules of an imported source. The arming note reflects `config.yml` only; a decision recorded with `/alam arm` is not visible to the extension.

The permissions lens counts the `escalate` directive of `Escalation::Steps`, which the resolver demands at issuance and load-time verification does not report.

### Dispatch order

Candidates are assembled as the plugin arms rules: units at the top of the definitions directory in order of file name, automata in declaration order, rules in member order. A rule is a candidate under each event it declares, once. The candidates of an event are ordered by descending priority of their automaton; equal priorities keep the order of assembly.

An exclusive rule that holds keeps every candidate ordered after it from being offered the event. A sequence holds only on the event that completes it, the last one it declares. A unit with errors still takes part here; the server arms no rule of a unit it rejects.

### Simulation command

The command has the form `/alam simulate <kind> <player> [data]`. The kind is the last event the rule declares. The data is derived from the guard where it holds, by conjunction, the primary field of the event equal to a literal or a constant, or the score at or above one. Elsewhere a placeholder names the field. The command is a starting point, not a proof that the rule fires.

## Emphasis

| Level | Measures | Durations | Rendering |
|---|---|---|---|
| Calm | `WARN`, `CENSURE` | Up to 1 hour | Text colour |
| Notable | `MUTE`, `KICK`, `QUARANTINE` | Up to 1 day | Text colour |
| Heavy | `SUSPENSION` | Up to 30 days | Text colour |
| Terminal | `CUSTODY` | Beyond 30 days; a permanent rung of a ladder | Bold text, background, overview ruler mark |
| Inert | - | - | `DryRun::Forced`, greyed italic |

A duration inside the trigger of a rule is a window, not a term, and is not coloured.

A dotted underline marks what the layout of a sanction decides: the text of the layout key, `Duration::Permanent`, `Escalation::Steps`, and a measure that differs from the measure of the layout. These marks exist only in a verified unit.

The word `exclusive` is bold where its rule suppresses a candidate and greyed where it suppresses none.

A strip at the left of the lines of a trigger, a guard and a verdict shows the evaluation phase: reduced at load, run at dispatch with access to the environment, run at dispatch without it.

All of the above follow `alamAnalyzer.emphasis.enabled` and take contributed theme colours, which `workbench.colorCustomizations` overrides.

## Expansion

`ALAM: Expand Template or Expansion at Cursor` opens a document beside the editor.

- On a template instantiation: the selected body with each parameter replaced by the source of its argument. Instantiations inside the body are left as written.
- On an `expand` declaration: the layouts it stamps, in the notation of the layout file. Available only in a unit without errors.

The document of a template instance is a fragment; no diagnostics are published for it.

## Server comparison

`ALAM: Check with the Server Compiler` runs the compiler of the plugin over the unit of the active editor and compares its diagnostics with those of the analyzer.

Preparation, once and after every change of the Java sources:

```text
gradlew alamCheckClasspath
```

The task compiles the `tool` source set (`src/tool/java`, not part of the plugin archive) and writes `build/alam-check.args`. The extension starts `java @<file> org.synergyst.minutiae.tool.AlamCheck` directly. Java 21 is required; `alamAnalyzer.server.javaCommand` takes a full path to the executable.

- The unit is planned as its file stands on disk.
- The run assembles no layouts. Findings against layouts are not compared.
- In a unit without imports a positioned server diagnostic is matched by code, line and column. A diagnostic without a position, and any diagnostic of a unit with imports, is matched by code alone.
- A server diagnostic the analyzer lacks is a divergence. An analyzer error is a divergence only when the server accepts the unit.
- Divergences are published as warnings under the source `alam (server)` and withdrawn when the document changes.
- Every run writes both sets of diagnostics and the divergences to the output channel `ALAM Server Check`. A run by command names its outcome in a notification.

A source in a subdirectory of the definitions directory is not checked by itself: the server never plans it as a unit.

## Semantic highlighting

Names are classified by the kind of their symbol. The contributed token type `angleBracket` tells the brackets of a type-argument, event or instantiation list from the relational operators of the same spelling. The contextual words `exclusive` and `priority` are keywords in the one position where they are reserved.

| Modifier | Carried by |
|---|---|
| `declaration`, `readonly`, `defaultLibrary` | Standard meaning |
| `guard`, `verdict` | The name of a template of that kind; `Guard::Always` |
| `query` | A function that reads the enforcement environment |

## Commands and settings

| Command | Effect |
|---|---|
| `ALAM: Show Analyzer Build` | Version and build identifier of the running extension |
| `ALAM: Set Data Directory` | Stores the data directory in the workspace settings |
| `ALAM: Expand Template or Expansion at Cursor` | Opens the expansion of the construct at the caret |
| `ALAM: Check with the Server Compiler` | Runs the comparison for the active unit |

| Setting | Default | Meaning |
|---|---|---|
| `alamAnalyzer.workspace.definitionsDirectory` | empty | Directory import paths are relative to |
| `alamAnalyzer.workspace.dataDirectory` | empty | Directory of the rule file, the layout file and the configuration |
| `alamAnalyzer.workspace.exclude` | `**/{build,out,target,node_modules}/**` | Files not analysed unless open |
| `alamAnalyzer.emphasis.enabled` | `true` | Emphasis, underlines, the `exclusive` mark and phase strips |
| `alamAnalyzer.server.checkOnSave` | `false` | Runs the server comparison on save |
| `alamAnalyzer.server.argumentFile` | empty | Java argument file; searched as `build/alam-check.args` when empty |
| `alamAnalyzer.server.javaCommand` | `java` | Command that starts the Java runtime |
| `alamAnalyzer.development.reloadOnInstall` | `true` | Reloads the window when the install script signals another build |

Code lenses and inlay hints are switched by the editor settings `editor.codeLens` and `editor.inlayHints.enabled`.

## Limits

| Quantity | Bound |
|---|---:|
| Nesting of expressions and types in the parser | 200 |
| Nesting of checked expressions | 500 |
| Nesting of applications / of expression evaluations at compile time | 512 / 1500 |
| Nesting of template walks in verification | 48 |
| Nesting of YAML blocks and flow collections | 64 |
| Nesting of generated records and lambdas in a fix | 4 |
| Depth of the walk of a definitions directory | 8 |
| Units of a definitions directory | 2000 |
| Rule names spelt out by a membership lens | 8 |
| Characters of a text constant shown inline | 40 |
| Quiet interval before an open document is analysed | 150 ms |
| Slice of the background analysis | 12 ms |
| Server compiler run | 30 s |

## Localisation

Interface strings are rendered through `vscode.l10n` with Russian and Ukrainian bundles; manifest strings through `package.nls`. A test fails the installation when a key lacks an entry in a bundle.

Diagnostics, the pages of diagnostic codes, the server comparison report and log output are English.

## Verification

```text
node --test
```

The tests cover the lexer, parser, grammar table, name resolution, type checking, evaluation, verification, layout binding, the YAML reader, the rule registry, completion, signatures, hints, navigation, rename within and across units, quick fixes, lenses, the dispatch order, emphasis, expansion, queries, the server comparison logic, the manifest and the liveness protocol. Each quick fix is applied to its source and the result is analysed again.

The adapters under `src/*.js` create no editor objects under test and are checked in an editor. The units shipped with the plugin are lexed, parsed and resolved by the tests when the repository holds them.

Agreement with the server is established per unit by the server comparison, not by the test suite.

## Licence

The extension is part of Minutiae Enforcement and is not published to a marketplace. Its manifest marks it private and unlicensed.