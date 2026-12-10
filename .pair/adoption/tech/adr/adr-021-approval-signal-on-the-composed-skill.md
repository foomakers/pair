# ADR-021: The non-interactive signal is an argument on the composed skill, not a note on the caller

## Status

Accepted

## Date

2026-08-24

## Context

- Extends the [resolution cascade](../../../knowledge/guidelines/technical-standards/ai-development/skill-conventions/resolution-cascade.md) and [guided / quick setup](../../../knowledge/guidelines/technical-standards/ai-development/skill-conventions/guided-quick-setup.md) conventions with a shared signal, and introduces [approval-rounds.md](../../../knowledge/guidelines/technical-standards/ai-development/skill-conventions/approval-rounds.md) as its single statement. Neither existing convention is otherwise changed.
- Two composable families end in an **unconditional developer-approval round** with **no non-interactive signal**: `assess-*` (cascade Path A steps 3-4 "Confirm the override with the developer", each skill declaring its own prompt, plus Path C "Developer approves" and Path B keep-or-redo) and `map-*` (`/pair-capability-map-subdomains` Step 3, `/pair-capability-map-contexts` Step 4 — "Approve or adjust?").
- A caller that must not ask had to **declare, per composed skill, that it suppresses that skill's round**. `/pair-process-bootstrap`'s quick depth did so twice (disclosed deviations 2 and 3 of `quick-mode-defaults.md`, mirrored by caller-side notes in Steps 2.2 and 3.5).
- That shape is **structurally blind**: a caller-side note cannot see the *next* composed skill that asks. The same defect was found twice in consecutive review rounds on one PR (`assess-*`, then `map-*`); every miss is a run hanging on an unanswerable question while the caller's disclosure reads complete.
- Constraint: **guided behaviour is untouchable.** A caller passing nothing gets today's behaviour word for word.
- Constraint: **one gate must survive.** `/pair-capability-map-contexts` HALTs on an unbalanced + volatile relationship offered with neither mitigation nor acceptance; writing a domain model recording a coupling risk nobody judged is worse than one question.

## Options Considered

### Option 1: Keep caller-side suppression, add a checklist

- **Description**: leave the mechanism; add an authoring checklist.
- **Pros**: no skill changes; zero blast radius.
- **Cons**: current shape plus a reminder. The failure is a caller *not knowing* what its composed skill does; a checklist gives no way to discharge it and is unenforceable — the set of asking surfaces is knowable only by reading every composed skill at writing time.

### Option 2: An environment probe inside each skill (TTY detection)

- **Description**: each skill detects a non-interactive environment (no TTY, CI) and skips its rounds.
- **Pros**: no argument to thread; a forgetful caller is still safe.
- **Cons**: skills are executed by an agent inside a session, not a shell — TTY is not readable by them, and where readable it answers the wrong question (a supervised batch legitimately wants no rounds; a piped interactive session legitimately wants them). Behaviour becomes **environment-dependent and untestable**, and strands the one gate that must fire regardless.

### Option 3: Reuse `$mode: quick` as the signal

- **Description**: give every family member the `$mode: quick` selector `/pair-process-bootstrap` declares.
- **Pros**: one vocabulary for "the quick depth"; no new argument name.
- **Cons**: `$mode` is **taken and means something else** — `/pair-capability-assess-cost` and `/pair-capability-assess-security` use it for `classify`/`report` and `review`/`audit` (different algorithms, not depths). It conflates a *setup depth* with *whether one round is asked*, forcing skills with no depth to declare one, colliding in exactly the targeted family.

### Option 4 (chosen): `$approval` — a shared argument, defaulting to today's behaviour

- **Description**: `$approval: interactive | auto`, declared by every skill with an approval round. Omitted ⇒ `interactive` ⇒ unchanged. Under `auto` a round resolves by kind: **confirm-a-proposal** accepts as-is and reports; **keep-or-redo / existing-vs-proposed** keeps what is recorded and reports the unapplied delta; a **judgement gate** — a round with no proposal to accept — still HALTs. The rounds the cascade owns (Path A, Path B) are qualified in the cascade doc once.
- **Pros**: the caller states its depth **once** and cannot miss a surface (obligation moved to the composed skill). Default makes the change **guided-neutral by construction** (absent argument resolves to the text already there) — not *provably*: the shape guarantees it, enforcement is a phrase heuristic (Trade-offs), and once a directive placed on the wrong side of the `auto` clause broke the prose while the shape held. The three-kind resolution derives the surviving HALT from the mechanism — a gate is where the skill *cannot state what the human would be accepting*. **Mechanically enforceable**: an argument row plus a signal named in the asking step are greppable per skill present, no count anywhere.
- **Cons**: a **new argument on eleven skills** (nine `assess-*` with a round, plus both `map-*`); enforcement rests on a **textual** convention (an approval-round line must name the signal) — a novel phrasing the pattern set does not recognise is a round the gate will not see. Not hypothetical: the first pass qualified *confirmation* rounds and missed three *tie-break* rounds ("present top 2 with trade-off analysis", "ask developer to choose"), so the gate was green over a hang until review. Mitigated by one tested production module with injection tests (extended to choice rounds and family sub-docs) and by qualifying shared rounds in the cascade rather than eleven times. Second cost: a caller must now *pass* something it only documented, so a caller that neither passes nor discloses is silently interactive again — visible as a hang, not a red gate.

## Decision

**Adopt `$approval` (Option 4): one shared argument on the composed skill, `interactive` by default, honoured by every skill that declares an approval round — with `auto`'s resolution fixed per round kind, and a judgement gate exempt by construction.**

The mechanism **belongs to the convention, not to a caller**: stated once in `approval-rounds.md`; the cascade doc qualifies the two rounds it owns; each skill declares the argument and qualifies only its own local rounds. `/pair-process-bootstrap`'s quick depth passes `$approval: auto`; its disclosed deviations 2 and 3 and the caller-side notes in Steps 2.2 and 3.5 are retired.

Option 2 rejected on **correctness** (a probe answers an adjacent question and cannot exempt the surviving gate); Options 1 and 3 on **enforceability** and **vocabulary collision**.

Two corollaries:

- **`auto` never means "do not report".** A suppressed round still owes its content to the caller through the skill's Output Format; the audit trail stands in for the human not asked.
- **A round that writes before it asks cannot be qualified.** Under `auto` the write happens and the question that would have prevented it never runs. Neither family has that shape — `assess-*` is output-only (ADR-009) and both `map-*` skills approve in the step before the one that writes — so the convention states the rule for future authors.

## Consequences

### Benefits

- A caller passes **one** signal and every composed skill in both families honours it; the defect class cannot recur in an eleventh surface because the obligation lives where the round is.
- **Guided is untouched by construction**: the qualified step *is* the old step when `$approval` is absent.
- The surviving `/pair-capability-map-contexts` HALT is derived, not excepted: `auto` suppresses asking, never judging.
- Enforced over the corpus, per skill present: a future family member either honours the signal or fails the gate — no count or list to maintain.
- Both families' approval semantics are stated **once** instead of in each composing caller.

### Trade-offs and Limitations

- **Enforcement is a declared marker, not prose interpretation.** The first six review rounds enforced the convention by reading keywords out of a layout-derived span (whole file, step block, ±400-character window, sentence). Each narrowing closed one instance and left the class alive: a layout-derived span does not fail when prose changes shape — **it widens**, and something unrelated satisfies it. The fix is a marker on the round's own line (`<!-- approval-round: kind=…; auto=… -->`) with both values from **closed enums**: attachment is line identity, and a bad resolution is *unrepresentable* ("resolve the tie by whichever is listed first" has no spelling). Prose checks remain, keyed on the marker, verifying the sentence agrees with the declared contract. Convention corollary: **no check may degrade to a wider scope or an empty input when parsing fails.**
- **Residual textual enforcement.** The gate still recognises an *unmarked* round by phrase patterns — confirmations ("Developer approves", "Approve or adjust?", "ask for confirmation") **and choices** ("ask developer to choose", "present top 2 with trade-off analysis", "Developer chooses"). A round phrased outside that set is invisible to it; the missed tie-breaks prove it bites. The set is one tested module with injection tests, matched on verbs not nouns (a sentence *reporting* a decision is not flagged), file scope every markdown a family skill's directory contributes — `SKILL.md` **and** disclosed sub-docs. A heuristic over prose, not a type system — now only the SAFETY NET for a round nobody marked.
- **The AC2 guard is a closed phrase list too.** `findGuidedDrift` catches `auto`-only vocabulary leaking into a round's guided half (qualifying a round quietly changing the question a guided caller is asked). It matches **five** phrases; a paraphrase outside the list is not detected. Each heuristic closed a defect that had shipped and is a tested module extensible in one place.
- **A caller must now pass the signal.** One that neither passes nor discloses is interactive again; symptom is a hang, not a red gate. Only `/pair-process-bootstrap` (quick depth) is converted here.
- **UNTRACKED RESIDUAL — the other automated callers.** `/pair-process-refine-story` (and through it `refine-batch`), and any loop composing the `map-*` skills, still pass nothing and still ask. The mechanism exists; threading it is caller-side work outside this change. **No existing card covers it** (#237, to which an earlier draft deferred it, is "Package-local adoption (override): co-located rules, diff-scoped skills" and unrelated); whoever picks it up files the card. **Update:** for `/pair-process-refine-story` and `refine-batch` this is now addressed by story #523 and [ADR-028](adr-028-autonomous-prepare-r3-11-exception.md) (phase 0 lifts only under `$approval: auto` AND `$prepare: never|when`).
- **One more argument in a corpus that prizes small argument tables.** Accepted: one row, identical in every skill, pointing at one convention.
- **Two of the eleven `assess-*` skills do not declare it** (`assess-cost`, `assess-coupling`) — neither has an approval round. The gate is defect-driven (every round found must be qualified), not name-driven, so no argument exists that nothing honours; the day either grows a round, the gate requires the row.

## Adoption Impact

- **`.pair/knowledge/guidelines/technical-standards/ai-development/skill-conventions/approval-rounds.md`** (new, plus its index row in that directory's `README.md`) — single statement of the signal, default, per-round-kind resolution, reporting obligation and authoring obligation. Generic/portable per that directory's scope note, so it does not cite this ADR back.
- **`resolution-cascade.md`** — Paths A and B qualified with `$approval` once, for every skill following the cascade; the per-skill delta list states these two rounds are never restated per skill.
- **`guided-quick-setup.md`** — a quick depth composing other skills forwards the depth as one signal instead of disclosing per-composed-skill suppressions.
- **Eleven skills** — nine `assess-*` with an approval round (`assess-security` included, whose only rounds are its audit-mode Path A/B) plus both `map-*`: an `$approval` argument row and each local round qualified, confirmation and tie-break alike.
- **`/pair-process-bootstrap`** — quick mode composes `assess-*` and `map-*` with `$approval: auto`; `quick-mode-defaults.md` deviations 2 and 3 and the Step 2.2 / 3.5 caller-side notes are retired.
- No change to `architecture.md`, `tech-stack.md` or `infrastructure.md` — a skill-corpus convention, not a stack or boundary decision.

## References

- Story: #410 (raised as review finding 5 on PR #408, story #278)
- Extends: the resolution cascade and guided/quick setup conventions · relies on ADR-009 (`assess-*` output-only) for the no-write-before-ask corollary
- Implementation: `packages/knowledge-hub/dataset/.skills/capability/{assess-*,map-*}/SKILL.md`, `dataset/.skills/process/bootstrap/{SKILL.md,quick-mode-defaults.md}`, `packages/knowledge-hub/src/tools/skills-conformance-check.ts` (the corpus gate), `qa/release-validation/CP9-quickstart-onboarding.md` (MT-CP903)
