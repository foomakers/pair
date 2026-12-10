# Decision: Adoption-informed generation is a KB convention the generating skills point at — not a fourth capability, and not a step written three times

## Date

2026-08-19

## Status

Active

## Category

Convention Adoption

## Context

Story #280 (R3.13): story generation reads the project's own history — ADRs, decision log, context map — before drafting, so a generated story stops re-proposing what a decision already rejected. Three skills author story content: `/pair-process-plan-stories`, `/pair-process-brainstorm` (phase 3 triage) and `/pair-process-refine-story`.

Forces:

- The story's own risk: _"'adoption-informed' is vague and each touched skill interprets it differently"_ — written into each skill, the read drifts into three source lists, three scopes, three ways of citing; the drift `skill-conventions/` was extracted to stop (idempotency restated in 28 skills, graceful degradation in 34).
- D24: `/pair-process-brainstorm` was admitted as the _only_ new process skill, and the assess/verify family already answers "read adoption and report". A new reader skill would be a **third place that reads adoption context**, alongside `/pair-capability-verify-adoption` and the `assess-*` cascade.

## Decision

**The reading step is defined once as a KB convention — [`skill-conventions/adoption-informed-generation.md`](../../knowledge/guidelines/technical-standards/ai-development/skill-conventions/adoption-informed-generation.md) — and each generating skill carries a pointer plus its own subject delta. No new skill, no per-skill restatement.**

The convention is the single home of the mechanics, which the skills do not restate:

- **Sources and read order** — `adoption/tech/adr/`, `adoption/decision-log/`, then the context map (DDRs reached through it); **an id never orders anything**.
- **Bounded read** — stage 1 indexes every record from its head **metadata alone**, one directory-wide pass per source; stage 2 opens only the bodies in the item's scope. The mitigation for the story's cost signal (adoption history bloating every generation prompt), and why the class stayed `cost:yellow`.
- **Precedence** — only _live_ authorities (`Accepted` ADR/DDR, `Active` ADL, in any amended form); most recent **by `Date`**, **never by id**; a `Category: Analysis` entry is context.
- **The three effects** — constrain, cite, flag a revisit.
- **The degradation ladder** — never a HALT (D21).

**The citation forms are the one exception to "the skills do not restate":** `(per ADR-013)`, `(per decision-log/<date>-<topic>)`, `(per DDR-004)`, `(per context-map: <term>)` are listed inline by each skill that writes a citation into its generated artifact (`plan-stories`, `refine-story`, `plan-epics`) — for the executor reading that skill in isolation. A conformance guard pins every list against the convention.

Each skill states only: its **subject** (the epic + its candidates / the placed blob / the one story), where the citation lands, and which confirmation prompt shows the revisit flags.

**The read is read-only.** Generation never writes a decision record; recording stays with the developer and `/pair-capability-record-decision`. The context map's inline glossary maintenance by `/pair-process-brainstorm` and `/pair-process-refine-story` is the documented exception and is _not_ part of this read.

**Specified, not implemented.** No executable module reads adoption on the skills' behalf: the skills are natural-language and their executor is the assistant, so a TypeScript reader would be a second implementation nothing invokes. The executable part is the guard: `adoption-informed-generation.test.ts` pins the convention's contract, that each of the three skills points at it, and that none of them names the source directories itself (the anti-drift assertion).

## Alternatives Considered

- **Restate the step in each of the three skills**: rejected — the drift the `skill-conventions/` extraction exists to prevent, and the risk the story named.
- **A new `/pair-capability-read-adoption`**: rejected — a fourth reader of adoption context against D24, and a composition every generating skill would have to make required (or degrade around) for one bounded read.
- **Fold it into `/pair-capability-verify-adoption`**: rejected — that skill audits already-written code for conformity; generation needs the decisions as _input_, before anything exists to audit. One skill, two unrelated verbs.
- **Ship an executable adoption reader** (a `@pair/knowledge-hub` module): rejected — nothing in the natural-language flow would call it; an unenforced second source of truth. The conformance test guards the words the executor actually reads.

## Consequences

- A change to how generation reads adoption is a one-file edit plus a mirror, not a three-skill sweep — and the guard fails if a skill starts re-describing the mechanics.
- Generated stories carry citations in the body: reviewers and refiners get the "why this shape" without opening the adoption tree; cost: slightly longer story bodies.
- `/pair-process-brainstorm`'s SKILL.md absorbed the addition against its 28 KB progressive-disclosure budget, which binds on the **installed mirror** (the copy an assistant loads, systematically larger than its dataset source): mirror 28,478 B, ~194 B of headroom. The budget was not raised — the adoption-read degradation ladder moved into the `degradation.md` sibling and four Notes restatements were removed. The next addition to that skill needs another split.
- Verification for this class of change is a **hand-traced fixture dry-run** (seeded adoption + empty adoption), reported on the PR, plus the static conformance guard — there is no runtime to assert against.

## Adoption Impact

- `.pair/knowledge/guidelines/technical-standards/ai-development/skill-conventions/adoption-informed-generation.md` (+ dataset source) — the convention itself; registered in that directory's README index and in `.pair/llms.txt`.
- `plan-stories` (Step 2b), `refine-story` (Step 1b), `brainstorm` (phase 3 preamble) — pointer + subject delta, in both the dataset source and the installed `.claude/skills/` mirror.
- `plan-epics` (Steps 3-4) — persists a citation / `Revisits` supplied on `$candidates`; it runs no read of its own.
- `.pair/knowledge/skills-guide.md` (+ dataset source) — the Adoption Files matrix lists the three generating skills as readers of ADR and ADL.
- `packages/knowledge-hub/src/conformance/adoption-informed-generation.test.ts` — the guard.
- Docs site: `concepts/adoption-files.mdx` and `developer-journey/iteration.mdx`.

## References

- Convention precedent: [to-issues-triage.md](../../knowledge/guidelines/technical-standards/ai-development/skill-conventions/to-issues-triage.md) (#231) — same shape: one convention, per-skill deltas, one conformance guard
- Spec G3; D24 (one new process skill; capabilities are composed, not multiplied) and D21 (missing optional context degrades, never HALTs)
