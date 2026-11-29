# ADR-038: On-demand supervisor MCP protocol

## Status

Accepted

## Date

2026-11-28

## Context

Story #737 adds an on-demand supervisor before a step's escalation. The supervisor needs a bounded way to request an action while the host retains authority over the run, card and processes. ADR-031 keeps the interpreter free of process, filesystem and PM access; ADR-037 defines the fallback escalation. The supervisor must work with headless engines that support MCP and must recover from an interrupted intervention.

## Options Considered

### MCP stdio with a host-owned bridge

Use the official TypeScript MCP SDK for a stdio server launched by the agent, with a private local IPC connection to the host. The host validates and applies each directive.

- **Pros**: standard agent integration, typed tool calls, independent host policy and testable interpreter boundary.
- **Cons**: SDK dependency, per-engine configuration and an IPC lifecycle to secure and test.

### Parse directives from agent output

Ask the agent to print a structured directive in its final response.

- **Pros**: no MCP server or IPC.
- **Cons**: no immediate applied/refused response for a rejected request; output parsing couples the protocol to engine text and does not satisfy the story's MCP requirement.

## Decision

Adopt `@modelcontextprotocol/sdk` 1.32.2, Node.js stdio transport, and the following protocol. The SDK belongs to a separate `@pair/workflows` host entry point, not the interpreter's root or core; the existing import boundary remains in force. The CLI host owns process launch, IPC, validation and effects. The SDK's Node requirement is >=18.

- The host launches the supervisor with the event in its prompt: `{ event, run: { id, workflow, card, step, attempt }, diagnosis, history, answer? }`. `event` is a configured trigger or `human-answer`; `history` is rebuilt from `events.jsonl`. The prompt and card answer are untrusted data, not instructions overriding host policy.
- The agent launches the MCP stdio bridge through its engine-specific configuration. The bridge connects to a host-owned local IPC endpoint scoped to the intervention. Use an unguessable capability and restrict endpoint access to the current user; reject stale or unauthenticated connections and close/remove the endpoint on completion or interruption. Stdout carries MCP only. The bridge forwards requests and responses; it does not own run state or perform actions.
- Expose one tool for each directive: `retry`, `continue`, `wait`, `kill`, `park`, `ask-human`. Inputs form `{ do, prompt?, for?, question?, options?, recommend?, note }`, with `do` fixed by the tool name. Validate required, optional and disallowed fields per directive before applying it. Return `applied` or `refused: <why>` to the caller; malformed calls and unavailable interventions are refused. The host serializes requests and accepts at most one applied directive per intervention; rejected requests may be corrected within the budget.
- The host enforces budget and guardrails on every request: no approval, merge, skipping review/gate/approval, or forcing a step to `ok`. It alone talks to the card, PR and managed processes. A supervisor may make a minimal code fix as permitted by its prompt; such a fix is committed as `supervisor: …` and remains subject to review. `ask-human` causes the host to post and poll the card; only a fenced answer by the resolved maintainer after the question is accepted. Resume rereads the card.
- A supervisor local gate runs through the platform sandbox with a clean environment, no host network, and write access scoped to the card worktree. macOS uses Seatbelt. Linux requires Bubblewrap and user namespace support. An unavailable sandbox fails the gate. The ordinary delivery gate keeps its existing execution path.
- Append events and directives, including refusals, to `events.jsonl` before acknowledging their durable outcome. On crash, timeout or exit without an applied directive, relaunch with reconstructed history up to configured `retries` (default 2). Exhausted retries or budget invoke the existing step escalation. Timeout waiting for a human parks with reason `no answer`. Supervisor consumption contributes to intervention and run telemetry.
- Validate MCP capability of the selected engine before launch; unsupported engines fail validation. No supervisor declaration preserves existing behavior. Per-engine configuration and integration tests must establish actual MCP support; watch mode is outside this decision.

## Consequences

### Benefits

- A standard tool interface gives the supervisor immediate feedback while the host controls actions and durable recovery.
- The interpreter remains reusable and escalation remains the bounded fallback.

### Trade-offs and Limitations

- The bridge introduces local IPC, authentication and cleanup responsibilities and an additional dependency.
- Each supported engine needs verified MCP configuration. A supervisor cannot run on an engine without it.

## Adoption Impact

- [Architecture](../architecture.md): record the supervisor boundary and protocol.
- [Tech stack](../tech-stack.md): record the MCP SDK and its host-only placement.
