# Decision: An approved `extend-current-card` delta is refused outright when the card speaks none of the recognized AC formats — fail-closed, never appended

## Date

2026-09-10

## Status

Active

## Category

Process Decision

## Context

`apply-scope-decisions` (US-479 S5, T-22) applies a maintainer's approved `extend-current-card`
delta mechanically: each approved `(AC id, description)` either **replaces** the obligation already
carried under that exact id, or is **added** as a genuinely new one. Resolution runs against
`cycle-state.mjs`'s `parseAcCard`, which recognizes exactly the adopted card dialects — the colon
convention (`AC-1: text`, `- **AC-1**: text`), story #479's checkbox convention
(`- [ ] **AC-01 — Title.** Description.`, and the title-less shape the script emits itself), and the
delivery template's numbered `**Given** / **When** / **Then**` blocks. It is deliberately not a
universal Markdown parser.

A third outcome needs a name: a card in which the parser recognizes **no** obligation
(`dialect: 'unknown'`). It was treated as an empty card (the approved AC appended under a
`## Scope extension (US-479 S5)` heading), refused as `ac-id-unresolvable` only if the requested
id happened to appear in the body, a **textual coincidence**. A card with acceptance criteria in a
table, definition list, numbered prose or any other unread shape, not labelled with the id token,
was indistinguishable from a card with none. This permits what Finding 6 was opened for: a second,
potentially contradictory definition of an existing obligation, reported as a successful `extended`.

## Decision

**`extendCard` fails closed on `dialect: 'unknown'`.** When `parseAcCard` recognizes no obligation
in any adopted dialect, the operation is refused **before any write**, with the typed error
`unsupported-card-format`, regardless of whether the requested id appears in the body:

- no `gh issue edit` is issued and the card stays byte-identical;
- no decision handoff is published, so the proposal keeps `status: pending` and `scopeEpoch` is not
  incremented;
- the maintainer sees an explicit typed refusal, not a silent success.

**The absence of an id token is not evidence that a card carries no obligations** — only that this
parser cannot read the ones it has. The refusal is scoped to the card, not to the id: a card that
*does* speak a recognized dialect keeps the existing, narrower behaviour — an id it cannot match
while others resolve is `ac-id-unresolvable:<id>`, and a genuinely new id is still added in the
shape that card already uses.

## Alternatives Considered

- **Keep the id-mention heuristic** (refuse only when the requested id appears unresolved in the
  body): rejected — a safety property would depend on whether the human spelled the
  same id in the card ("un mancato match NON dimostra che l'AC sia nuovo").
- **Widen the parser until any card is readable** (a general Markdown/AC extractor): rejected —
  out of scope; it turns a one-retry refusal into a guessing surface where a wrong guess writes a
  contradictory obligation onto a real card.
- **Append but flag the result for human review**: rejected — the write has happened by the
  time the flag is read; a contradictory AC pair on a live card is the state to prevent.

## Consequences

- A maintainer whose card is in an unsupported shape gets `unsupported-card-format` and must either
  restate the AC section in an adopted dialect or use the `new-card` action. This is one explicit
  retry, and it is the intended cost.
- A card with **no acceptance criteria at all** can no longer be extended by this action. This is
  accepted: the two cases are not distinguishable from the body alone, and the safe reading is the
  refusal.
- The previously-accepted case is now a **negative** test (`original card body for #42` + `AC-99`
  ⇒ refused, nothing written); the positive DT-16 test seeds a card with an existing AC in a
  supported dialect, assertions unchanged.
- Nothing else in the resolution contract moves: supported dialects, exact full-token id matching
  (`AC-1` vs `AC-10`), duplicate-id ambiguity within and across dialects, the Given/When/Then shape
  requirement and the semantic readback all behave as before.

## Adoption Impact

- [ADR-024](../tech/adr/adr-024-delivery-phases-are-skills.md) — Amendment 2026-09-10 (f) records
  this rule and corrects amendment (e)'s description of the unrecognized-card case.
- No change to `way-of-working.md` or to the scope-decision protocol itself: the maintainer's three
  actions, the authentication and the baseline hash are untouched.

## References

- Story #479, PR #480 — D4/S5, Finding 6 and its residual Caso A.
- ADL [2026-09-10-scope-proposals-are-a-human-decision.md](2026-09-10-scope-proposals-are-a-human-decision.md)
  — the decision protocol this rule constrains; unchanged.
- `cycle-state.mjs` — `parseAcCard` / `extendCard`; `.claude/workflows/pair-contracts/cycle-state.test.mjs`
  — the fail-closed tests and the amended DT-16 fixture.
