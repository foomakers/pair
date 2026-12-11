# Decision: a config reader detects the KEY loosely and accepts the VALUE strictly — and a shipped mirror is a governed copy

## Date

2026-08-28

## Status

Active

## Category

Convention Adoption

## Context

Story #251's review found one failure mode twice — in the resolver and in the gate around it.

1. **The resolver widened silently.** `parseWowProfileSection` matched key AND value with one strict regex. A `## Process Profile` line with an unbackticked VALUE (the shape the schema's key/value TABLE suggests) matched nothing and resolved to `default` (12 steps), nothing reported. The file's own rule says the opposite ("Every case below therefore HALTs rather than narrowing quietly"), and the failure ran in the **widening** direction, which no downstream check looks at.
2. **The gate measured the source, not the loaded copy.** `checkStepMarkers` ran over `dataset/.skills` only: deleting `<!-- process-step: id=review -->` from `.claude/skills/pair-process-review/SKILL.md` stayed green, so that step's gate never fires under `poc`. Same class as #280 ("it measured the DATASET copy only… the binding one is the installed MIRROR").
3. **The manual path had no entrypoint.** Nothing a human with no skills installed reads mentioned the profile.

## Decision

**Detection is loose, acceptance is strict, and an unreadable declaration HALTs.**

- The key regex accepts decoration (`- **profile**:`, `- profile:`, ``- `profile`:``) — "did the author mean to declare this key?".
- The value grammar stays as strict as the schema (backticked tokens) — "is this value readable?".
- A key detected with no readable value is a **HALT that restates the schema shape**, never ignored or guessed. The two questions must not share one regex.
- Two distinguished messages: `custom` with **no** `whitelist` key is not `custom` with an **empty** one.

**The rule binds every level of the declaration.**

- **Section heading**: detected as loosely as the key, case-insensitively. The comparison is **equality on normalized text**, never a prefix — `## Process Profile Gate` and `## Process-Profile-Gate` stay different sections. Normalization strips decoration on **every** side: emphasis, code ticks, a closed-ATX `#` run, a trailing parenthetical, trailing punctuation; a **leading** non-alphanumeric run and an optional `N.`/`N)` numbering; `-`/`_` map to a space and whitespace runs collapse. So `## Process profile`, `## 🎯 Process Profile`, `## 1. Process Profile`, `## Process  Profile` and `## Process-Profile` are the section: emoji headings are the corpus's house style (`## 🎯 Quick Start Process` in `AGENTS.md`/`CLAUDE.md`, `# 🤝 Way of Working` in the shipped template) and `Process-Profile` is story #251's own spelling. `## Process Profile ##` (closed ATX) and up-to-three-space indent are decoration; a setext heading HALTs.
- **Section position**: a second `## Process Profile` section HALTs ("keep one section") — the shipped template and this repo's adoption file carry a present but **empty** section, so a team APPENDING one must not lose to first-match. A heading at the wrong level (`#`, `###` or deeper) HALTs. The level check is a **separate scan**, not a widening of `sectionOfWhere`'s `^##` predicate, which also decides where a section ENDS: only the START is level-2-exact; a section ends at the next `##` or level-1 heading, and `###`+ stays INSIDE (as in `## The Catalogue` / `## Built-in Profiles` / `## Quick Start Process`).
- **Value**: readability is decided on the RESIDUE, not token count — strip backticked spans and separators; any residue HALTs the whole line. ``- `whitelist`: `implement`, review`` does not keep `implement` and drop `review`: narrowing is the worse direction per the schema, since a removed step is indistinguishable from a step not being due. For `profile`, more than one backticked value is unreadable, not "take the first". The value's case is not loosened: `` - `profile`: `POC` `` HALTs as unknown.
- **Duplicates**: the same key on two lines HALTs naming the key, in either order, counted per key (`` `## Process Profile` declares `profile` more than once (2 lines) ``) — never last-wins. A repeated step id in a whitelist HALTs naming the id, never deduped silently.
- **List marker**: all three CommonMark bullets (`-`, `*`, `+`) are accepted. A bullet-less or ordered-list key is DETECTED, lands in `unreadable` and HALTs with the schema: `` `profile`: `poc` ``, `` 1. `profile`: `poc` ``, `1. profile: poc`. Backticks on the key are required only on the marker-less line, where they are the only signal separating a declaration from a sentence mentioning the key (`profile: poc` stays prose); padding inside ticks (`` - ` profile `: `poc` ``) is decoration. Two author errors on one line compose; they do not cancel.
- **The key's CASE is detection-side.** The three key patterns are case-insensitive, canonicalized to lowercase at one point (`canonicalKey`), so the duplicate counter sees two spellings as one key twice and messages print the canonical name. `` - `Profile`: `poc` `` gets the declared profile; a `` - `Whitelist`: … `` line is not "profile `custom` declares no `whitelist`" (the schema's anti-pattern: "one message sends the reader hunting for a line their file does not have"). Rejected shapes (off-marker, blockquoted `` `Profile` ``) still HALT.
- **A decoration is a declaration; a quotation is documentation.** A **blockquoted** key (`` > - `profile`: `poc` ``, `> - profile: poc`) HALTs naming the shape. A documentation TABLE row (`| profile | … |`, any key case) is not a declaration: the schema and template DOCUMENT the keys in such a table, while a blockquoted list item appears nowhere as documentation. Both halves are stated in the schema, the adoption template, `/pair-next` Step 0.5 and both docs pages, pinned by unit cases both ways. A blockquote OPENS a block, so blockquoted prose under a key line is not a lazy continuation.

**The reader reads CommonMark, not lines.**

- **Line endings are normalized once, at the parse boundary.** Every line regex ends `(.*)$` with no `m` flag, so CRLF — the Windows default (`core.autocrlf=true`), what `pair update` writes there — otherwise silences every rule at once.
- **A fence is a fence however spelled; the recognizer accepts exactly what the skipper skips.** One fence scanner serves example extraction and section skipping: backtick and `~~~` fences, titled or uppercase info strings, four-space-indented blocks. A fence closes only on its opening character, on a run at least as long as its opener (an inner three-backtick fence does not close an outer four-backtick block).
- **A key is one line at the top level.** A value spilling past its key's line HALTs; dangling separator and lazy continuation are detected on the RAW remainder. A `custom` example runs past 130 columns and markdownlint's default line length is 80 (this repo disables MD013): a linter forbidding it means exempting the line, as the schema and adoption template state. An indented key HALTs (four spaces or a tab is both an indented code block and a sublist item).
- **An HTML comment is not content.** Comments are masked before heading/key scanning, like fences: commenting out a section parks a previous profile.
- **A truncated view is not a view.** An unterminated fence or comment HALTs the file.

**A HALT yields NO step set — a discriminated union.** `ProfileResolution` is `ResolvedProfile { ok: true, profile, enabled, warnings } | HaltedProfile { ok: false, halts }`; callers use `profileProblems(resolution)`, and the compiler rejects reading a step set from a halted resolution. Prose readers too: a HALT stops the run, it does not continue on `default`.

**Every shipped surface carrying the declaration, an example or the convention is governed** (`skills:conformance` and the conformance suite).

- **A shipped mirror is a governed copy, not a build artifact.** Marker + gate pointer are bound on `.claude/skills/pair-*/SKILL.md` too, mapping names through the real `pair update` transform (`installedSkillDir`).
- **A GENERATED copy is a governed copy too — for the KB and the root entrypoints.** `checkInstalledProfileCorpus` binds step ids, how-to, `requires` and built-in whitelists of `.pair/knowledge/**/step-catalogue.md` and `.pair/knowledge/**/process-profiles.md` to the dataset (executables via `installedSkillDir`) and runs the manual-path check on root `AGENTS.md`/`CLAUDE.md`. Gated on the installed KB tree existing; present ⇒ each governed file is REQUIRED.
- **Binding a generated copy means its PROSE.** The installed `.pair/knowledge/**/skill-conventions/process-profile-gate.md` — the file all twelve installed step skills point at, sole home of the prompt wording, "proceed silently, byte for byte", the HALT carve-out and `$approval: auto` ⇒ `auto=halt` — is read fail-closed for the DIRECT and COMPOSED clauses, `auto=halt` (carried by no delta) and the completion-report clause. The example sweep is path-based (`profileExampleErrors`) over both installed KB copies.
- **The manual path is governed at its entrypoint.** `AGENTS.md`'s "Without skills" flow carries a profile step before "identify your task"; `checkManualPathEntrypoint` asserts it on the SECTION, not the file.
- **A file the gate names as checked is read as what it IS.** Both way-of-working files go through `resolveProcessProfile` as declarations (`PROFILE_DECLARATION_FILES`), plus the example sweep; a docs `.mdx` page stays example-only. The sweep reaches `apps/website/content/docs/**` and this repo's `.pair/adoption/tech/way-of-working.md` (what `/pair-next` reads here); precedent for reaching outside the package: `MIRROR_SKILLS_DIR`.
- **A guard that cannot find its input says so.** In `checkShippedProfileProse` a missing or renamed governed file (five, two under `apps/website/content/docs/**`) is an error naming the path and the two lists to update — the fail-closed rule in `approval-rounds.md` ("a guard that answers 'nothing to check' when it cannot parse its input is indistinguishable from a guard that passes").
- **A shipped worked EXAMPLE is recognized by its key lines, not a heading inside its fence** (`extractProfileExamples`): a fence with a `profile`/`whitelist` key line is an example, given the enclosing heading when it has none — the shipped adoption template puts bare key lines in a fence under the section. Examples go through the real resolver (one resolving with a prerequisite warning is red) and are labelled by position and by what they DECLARE.
- **A convention's normative snippet is pinned to its corpus.** `process-profile-gate.md`'s "what stays in the skill" block is the `/pair-process-refine-story` block verbatim, asserted byte-equal.
- **A per-skill obligation is checked per skill.** `checkOneStepMarker` requires marker + pointer somewhere in the dir; AC6's direct-invocation gate is checked on each of the twelve step skills' delta as CLAUSES (`checkStepDelta`: direct ⇒ warn + confirm/HALT; composed ⇒ never prompts, degrades as not installed) over the `## Process Profile` section plus disclosed siblings, dataset and mirror. A link climbing OUT of the skill dir does not count.
- **A composition beat states the profile per COMPOSED STEP.** The guard asserts the clause per composed step id in the composer's delta, inside the same `##`/`###` block as that step's executable. The four composers reaching DDD mapping — `refine-story`, `plan-tasks`, `plan-epics`, `bootstrap` — name the profile at the composition beat and in graceful degradation, as `brainstorm` did; under `poc` none composes `/pair-capability-map-subdomains`. `/pair-process-bootstrap` composes `/pair-process-specify-prd` only when enabled (a `custom` whitelist with `bootstrap` but not `specify-prd` is legal — AC9 reports, does not repair, and the PRD session WRITES an adoption file); disabled, it degrades as "not installed" — HALT at Phase 0 with the how-to-01 pointer.
- **A guard whose subject list comes from the file under test de-scopes itself.** The composers guard's list is the **union** of three sources: the delta's `composer of` clause, the `## Composed Skills` table, and a corpus scan restricted to the OBJECT of a composition verb — `/compos\w*[^.;:\n—]{0,60}/` (a `compos*` token and the ≤60 characters after it, stopped at the first sentence/clause boundary). For the four composers the scan yields exactly the declared set, dataset **and** mirror: `bootstrap` → `specify-prd`, `define-subdomains`, `define-bounded-contexts`; `refine-story` → both `map-*`; `plan-tasks` → `define-bounded-contexts`; `plan-epics` → `define-subdomains`. Not a third declaration: removing the composition from the algorithm is the skill ceasing to compose.
- **A completion report is a governed surface.** `/pair-next` Step 5's rule ("never name a disabled step") is stated once in the convention and applied by every report naming a catalogued step, the `Next:` line included: eight reports carry the filter; a ninth reddens until it does.

## Alternatives Considered

- **Keep the strict regex and document harder**: rejected — the bad line came from copying the file's own table; the failure is silent by construction.
- **Accept an unbackticked value**: rejected — grammar becomes guessable ("is `poc.` a profile name?").
- **Assert the mirror by byte-equality only** (`skill-md-mirror`): rejected — directional dataset→mirror equality catches a _drifted_ copy, not a hand-edited one both guards read as legitimate; the marker is what the profile hangs on.
- **A follow-up card for the manual path**: rejected by AC8 and the success metric ("a project with no skills installed gets the same profile behaviour through the how-to path").
- **Return `enabled: []` on HALT**: rejected — trades widening for NARROWING, the worse direction. No honest step set exists; `process-profile.test.ts`'s flat view reports `profile`/`enabled` as `null` on a HALT, asserted by every halt case.
- **Dedupe whitelist ids** (`[...new Set(whitelist)]`): rejected — a silent repair picking one reading of an ambiguous line; a repeat is as plausibly an unedited copy-paste as a harmless duplicate.
- **Treat a blockquoted key as documentation**: rejected — the table row must stay documentation because governing files carry one; a blockquoted key appears nowhere, so HALTing costs nothing.
- **Route a case-variant key to `unreadableShapeHalt`**: rejected — rules case opposite to the heading and to every honoured decoration (bold, missing backticks, three bullets); HALT is for unacceptable VALUES.
- **Keep backticks required behind an ordered marker / in a blockquote**: rejected — it resolved `1. profile: poc` to `default` silently, and the combination is the likelier mistake (marker from the numbered prose, bare value from the table, same page).
- **Keep skipping an absent governed file** (so an adopter's knowledge-hub checks only what it ships): rejected — the list is fixed and all five ship here; a legitimate move is a one-line edit to `PROFILE_PROSE_FILES` / `PROFILE_DECLARATION_FILES`, the edit the gate should force.
- **Pin each delta to the snippet byte-for-byte**: rejected — the corpus ships three legitimate shapes (plain, `$approval`-family, `brainstorm`'s half disclosed to `degradation.md` under a byte budget); it would redden `brainstorm` or force duplication. Clause check, as `approval-round` markers do against layout-derived windows, one notch looser.
- **Widen `sectionOfWhere` to any level**: rejected — `###` sub-headings sit inside `The Catalogue`, `Built-in Profiles` and `Quick Start Process`; ending there truncates the three parsed documents.
- **Rely on `mirror-guard.test.ts` for generated copies**: rejected — it asserts byte-equality with `transform(dataset)` for the KB tree and both root files in the full suite, but `skills:conformance`'s PASS banner names these files and owes the actionable message ("the installed copy declares no step `brainstorm`").
- **Compare the installed convention byte-for-byte via `installedSkillDir`**: rejected — `mirror-guard.test.ts` covers equality; this gate owes the profile message ("no longer resolves the gate for an UNATTENDED run"), the same clause rule `checkStepDelta` applies — one rule, two levels.
- **Scan each skill's whole algorithm for named executables**: rejected — a whole-body scan before `## Graceful Degradation` returns 40 ids, mostly not compositions (`Next:` lines, "not for X, use `/y`", Callers matrices); 34 would redden. Adopted narrowed to the composition verb's object (Decision).
- **Keep the subject list on delta + `## Composed Skills` alone**: rejected — same author, same file, one pass: an id deleted from both silently drops its cases and its beat can then be gutted green.
- **Filter only the three named `Next:` lines**: rejected — the guard finds five more (`brainstorm`, `plan-epics`, `plan-stories`, `plan-tasks`, `refine-story`); exempting them rebuilds the hand-written-list defect.
- **Resolve the docs `.mdx` pages as declarations**: rejected — page prose is resolved by nobody; its fenced examples are swept already.

## Consequences

- A mis-shaped `## Process Profile` section stops the run with the schema handed back instead of restoring the full process; a well-formed `-` section sees no change; Windows behaves like Unix.
- `skills:conformance` fails on a hand-edited or half-regenerated mirror (`mirror: pair-process-review/SKILL.md: … declares no <!-- process-step: id=review --> marker`, exit 1). `.claude/skills/**` is in the conformance surface: a dataset edit needs a mirror regeneration, which `pair update` already does.
- A half-run `pair update` or hand edit of the installed KB copies or root `AGENTS.md`/`CLAUDE.md` is red; so is gutting the installed gate convention, a step skill losing its delta sentence, or a composer that stops naming a composed id.
- A profile typo in **this repo's** way-of-working is red (``unknown process profile `pocc` ``, exit 1); so is corrupting a worked example in the shipped `way-of-working.md` template, retitling a docs fence or shortening a website whitelist.
- An illustrative code block, in any of the three CommonMark forms, is never read as the profile and always checked as an example.
- The PASS line enumerates this story's checks, so green is evidence they ran.
- No shipped file changes under the stricter reader: none carries an indented or case-variant key line, and every later level-1 heading in gate-read files sits in a fence.

## Adoption Impact

None for adopters' code. Changes `packages/knowledge-hub/src/tools/skills-conformance-check.ts`, the shipped `AGENTS.md` template (one manual-flow step, mirrored to root `AGENTS.md`/`CLAUDE.md` by `pair update`), the profile schema's error-case table, the gate convention (one line) and the eight step skills whose report names a catalogued step (one sentence). Adopters inherit the stricter reader and the step on their next `pair update`; a well-formed section sees no change; under `default` no report changes.
