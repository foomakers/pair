# Codex

The OpenAI Codex CLI. MCP-native, reads `AGENTS.md`, discovers skills under `.agents/skills`, and exposes an in-session sub-agent primitive (`collaboration.*`).

## 1. Config File Locations

| Path | What | Committable |
| --- | --- | --- |
| `~/.codex/config.toml` | User config: `model`, `model_reasoning_effort`, `approval_policy`, `sandbox_mode`, `[features]`, `[mcp_servers.*]` | No (per developer) |
| `~/.codex/auth.json` | Login state | Never |
| `~/.codex/sessions/<yyyy>/<mm>/<dd>/rollout-*.jsonl` | One transcript per session, sub-agent sessions included | No |

Any `config.toml` key can be overridden per run with `-c key=value` (e.g. `-c model_reasoning_effort=low`).

## 2. Skill-Path Declaration

Codex discovers skills under `.agents/skills/<name>/SKILL.md`. pair ships them under `.claude/skills/`; a symlink `.agents/skills -> ../.claude/skills` makes every pair skill visible to Codex with no copy. Observed: a Codex session and its sub-agents loaded pair skills through that link (2026-09-28).

## 3. Project Context Loading

Codex reads `AGENTS.md` at startup and injects it into every sub-agent it spawns as well (observed: each spawned agent's first message is the repository's `AGENTS.md` block, followed by the task). No duplication with `CLAUDE.md` handling is needed on Codex's side.

## 4. Authentication

`codex login` — a ChatGPT subscription login (`codex login status` → `Logged in using ChatGPT`) is the **local-interactive path**; its usage counts against the ChatGPT plan. For CI, use an API-key login as Codex's own docs describe. No credential ever passes through this KB or `/pair-capability-setup-harness`.

## 5. Access Paths

**MCP yes**: servers declared under `[mcp_servers.*]` in `config.toml`, plus Codex's built-in app connectors (observed: `codex_apps` → `github.fetch_issue`). CLI remains the baseline pair's skills are written against; a failing MCP server (e.g. one needing OAuth) only logs an error and does not stop the session.

## 6. Model Provider Configuration

`model` in `config.toml` or `-m <model>` per run; reasoning effort via `model_reasoning_effort` / `-c model_reasoning_effort=<low|medium|high>`. Observed working for this guide: `gpt-6-luna` at `low` (probes) and `medium` (a cycle run). `spawn_agent` accepts its own `model` and `reasoning_effort`, so a coordinator can run stages on a different model than itself.

## 7. Headless Execution

`codex exec "<prompt>"` — always with **stdin closed** (`< /dev/null`): with an open stdin it waits for "additional input from stdin".

- `-o <file>` writes the final message; `--json` streams events (sub-agent spawns appear only in the session rollout, `~/.codex/sessions/...`, not in the `--json` stream).
- `--output-schema <file>` holds the final message to a JSON Schema — the hook for validating a stage's structured result against the same step contract the other realizations use.
- `-s <read-only|workspace-write|danger-full-access>`: a workflow run needs `danger-full-access` (worktrees outside the repo, `git push`, `gh` network).

### In-session sub-agents

With the `multi_agent` feature on (`codex features list`: `multi_agent stable true`), a session exposes, under the `collaboration` namespace: `spawn_agent` (a fresh agent), `followup_task` (resume the same agent), `wait_agent` (returns **no content**), `send_message`, `interrupt_agent` and `list_agents`. Resume is proven: a later `followup_task` to the same target recalled a secret without reading any file, with no second agent listed.

## 8. What Codex Does NOT Support

- **`resume_agent` / `send_input` / `close_agent`** are absent in 0.157.1 (they existed under earlier namespaces); resume is `followup_task`.
- **`wait_agent` returns no result content** — a stage's outcome is its published result, never the agent's chat.
- A spawned agent has the same tools as its parent, including `spawn_agent`.

## 9. Verified-Against Version

`codex-cli 0.157.1`, observed 2026-09-28 on macOS, model `gpt-6-luna`: probe sessions of the tool list and the `collaboration.*` signatures, and a `followup_task` resume probe.
