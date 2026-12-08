# Phase 2, Step 2.2: Assess-\* Orchestration — Detail

Disclosed from [SKILL.md](./SKILL.md) Step 2.2 — reached for the unresolved assessment domains. Resolve each named slot using [provider invocation](../../../.pair/knowledge/guidelines/technical-standards/ai-development/skill-conventions/capability-provider-invocation.md).

**Recommended sequence** (respects adoption file dependencies):

1. `bootstrap.assess-architecture` → proposes `architecture.md` content (needed by stack and infrastructure)
2. `bootstrap.assess-stack` → proposes core sections of `tech-stack.md` (needed by testing and AI)
3. `bootstrap.assess-testing` → proposes testing section of `tech-stack.md`
4. `bootstrap.assess-ai` → proposes AI section of `tech-stack.md`
5. `bootstrap.assess-infrastructure` → proposes `infrastructure.md` content (needed by observability)
6. `bootstrap.assess-observability` → proposes observability section of `infrastructure.md`
7. `bootstrap.assess-methodology` → proposes methodology section of `way-of-working.md`
8. `bootstrap.assess-pm` → proposes PM section of `way-of-working.md` (delegates to `/pair-capability-setup-pm` when installed)

After accepting a validated proposal, resolve `bootstrap.record-decision` for the supplied content, target and decision metadata. Confirm the returned decision and adoption evidence before use. If the default writer is absent, record manually. The built-in PM assessment can report delegated setup. Verify the PM adoption in that case and avoid a duplicate write.

**Section ownership** (each assess-\* proposal owns its section; `/pair-capability-record-decision` preserves the rest on write):

| Adoption File        | Section            | Owner Skill            |
| --------------------- | ------------------ | ---------------------- |
| `architecture.md`    | Full file          | `/pair-capability-assess-architecture` |
| `tech-stack.md`      | Core sections      | `/pair-capability-assess-stack`        |
| `tech-stack.md`      | Testing section    | `/pair-capability-assess-testing`      |
| `tech-stack.md`      | AI section         | `/pair-capability-assess-ai`           |
| `infrastructure.md`  | Core sections      | `/pair-capability-assess-infrastructure` |
| `infrastructure.md`  | Observability      | `/pair-capability-assess-observability`|
| `way-of-working.md`  | Methodology        | `/pair-capability-assess-methodology`  |
| `way-of-working.md`  | PM tool            | `/pair-capability-assess-pm`           |
| `way-of-working.md`  | Quality gates      | `/pair-process-bootstrap` (Step 3.2)|

**Parallel safety**: Because assess-\* skills only produce proposals (no writes), they can run in parallel freely. The actual writes happen serially through `/pair-capability-record-decision` (the sole writer), which preserves sections it does not own. The recommended sequence orders the proposals by adoption-file dependency.

**Partial installation**: Invoke each validated provider and use the manual assessment for each absent default. Stop on an invalid binding, failed invocation or invalid output. Each assess-\* skill is independent — partial installation is supported.

**In quick mode every invocation above also carries `$approval: auto`** — the family's non-interactive signal ([approval rounds](../../../.pair/knowledge/guidelines/technical-standards/ai-development/skill-conventions/approval-rounds.md)), stated once in SKILL.md Step 2.2 and repeated here because this file is what an executor reads while sequencing the calls. Guided passes nothing, and every round runs as written.
