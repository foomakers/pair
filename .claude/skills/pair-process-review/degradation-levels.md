# Phase 3, Step 3.2: Adoption Compliance Levels — Detail

Disclosed from [SKILL.md](./SKILL.md) Step 3.2. Use [provider invocation](../../../.pair/knowledge/guidelines/technical-standards/ai-development/skill-conventions/capability-provider-invocation.md) for each reached slot.

1. If Step 3.1 validated `review.verify-adoption`, invoke it with `$scope = all`. Validate its compliance findings. Report non-stack findings and follow Step 2.3 for a missing ADR.
2. If the adoption verifier's default is absent, scan the diff for new dependencies missing from [tech-stack.md](../../../.pair/adoption/tech/tech-stack.md). Record the limited coverage.
3. When either path finds an unlisted dependency, resolve `review.assess-stack` and apply the corresponding level:
   - **Levels 1 and 3 — stack provider available**: Invoke the validated provider in output-only mode and validate its proposal. On developer approval, resolve `review.record-decision` and use the validated provider to persist the approved content and target. On rejection, flag as CHANGES-REQUESTED.
   - **Level 2 — stack default absent with adoption findings**: Report the tech-stack findings for manual resolution.
   - **Level 4 — both defaults absent**: Report that automated adoption compliance was skipped and request manual verification.
4. Record the results and any limited coverage for Step 3.3.

For an absent default decision writer in any level, require the applicable manual decision record and adoption evidence. Retain the existing unresolved finding or ADR halt until that evidence is verified.
