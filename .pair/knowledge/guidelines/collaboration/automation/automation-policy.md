# Automation Policy — `tech/automation.md`

The optional `.pair/adoption/tech/automation.md` records the project's own automation decisions. This guideline defines its schema. How a workflow run is configured (YAML files, `--config`, tiers) is in [workflow-configuration.md](workflow-configuration.md), not here.

**Absent file, or absent section ⇒ nothing is declared and the zero-configuration default applies** (D21). It is never a degradation.

## Publish-PR Hooks

Optional shell commands `/pair-capability-publish-pr` runs at defined points. Each entry is a shell command string the project owns.

```markdown
## Publish-PR Hooks

- `pre-publish`: `pnpm mirrors:regenerate`
- `post-publish`: `pnpm notify`
```

- `pre-publish`: runs before the quality gate; a non-zero exit fails the publish.
- `post-publish`: runs after the gate passes, before the review dispatch; a failure is logged and never blocks.
- Absent ⇒ no hook step is attempted and nothing is logged about it.

## Harness

Supported agent harnesses, read by `/pair-capability-setup-harness`.

```markdown
## Harness

pi, opencode, claude-code
Requires: mcp
```

- **First line: a comma-separated list of harness names**, matching the guide filenames in the [agent-harness framework](../../technical-standards/ai-development/agent-harness/README.md). Order carries no meaning.
- **Declares what the project supports, never what to use.** Which supported harness runs a session belongs to the developer (`$harness`, or the interactive prompt).
- **Second line, optional: `Requires: <access-path>`** (today only `mcp`). Absent ⇒ no access-path requirement exists to fail against.
- **A harness not in the list, or a `Requires:` value the harness cannot satisfy ⇒ `/pair-capability-setup-harness` stops before writing any configuration**, naming the incompatibility.
- **Absent section ⇒ every harness in the framework is presumed supported.** Presence of the section is what turns the fitness check on.

## Related

- [Workflow Configuration](workflow-configuration.md): YAML workflow configuration, tiers and overrides
- [From the autonomy policy to workflow steps](from-autonomy-policy-to-workflow-steps.md): where the removed autonomy declarations went
- [Quality Model](../../quality-assurance/quality-model.md): the classification matrix, tier resolution and per-tier requirements
- [Agent Harness Framework](../../technical-standards/ai-development/agent-harness/README.md): what each declared harness name means
- [Collaboration Automation Framework](README.md): the surrounding automation guidelines
