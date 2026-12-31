# ADR-051: Codex skill evaluations

- **Status:** Proposed
- **Context:** #924; supplements ADR-041 if accepted.

ADR-041's real-model gate invokes Claude. The operator requires Codex high for all
model work. Codex reports token usage but does not report a measured USD cost, so
the existing hard USD cap cannot be enforced from its output.

## Proposed approach

Use isolated with-skill and without-skill directories, disable host skill discovery,
run each case at least three times per arm, and grade each LLM criterion with three
independent Codex high votes. Evaluate regex graders deterministically. Record
measured token counts and baseline deltas; reject missing usage or unsupported
graders. Codex's command trace is not a native `Skill` event, so Claude's routing
indicator cannot be represented as equivalent evidence.

## Open decisions and validation

The budget policy is unresolved. Do not substitute this runner into the gate until
an enforceable policy is adopted and the runner is validated with real model calls.
An offline end-to-end test exercises isolated arms, scoring, evidence and token
accounting using a simulated Codex process; it does not establish model equivalence.
The existing gate remains authoritative. This proposal does not claim
statistical or behavioral equivalence with Claude's plugin evaluator.

`skip_host_skill_discovery` hides the host catalog but does not restrict file reads.
The prototype uses a native macOS permission profile: it denies the user, temporary,
volume and other local installation roots, then grants read access to the canonical
evaluation arm and Homebrew. Local tests verify that the arm is readable, a sibling
is not, writes fail, and a loopback connection is denied. A real Codex run also
read its allowed fixture skill. Other paths, platforms and end-to-end baseline
isolation are not yet verified.
