# ADR-040: Project kinds as adoption files

## Status

Accepted. Amends [ADR-032](adr-032-step-kinds-contracts-and-result-collection.md).

## Date

2026-12-01

## Context

ADR-032 made a kind data (`StepKind`: skill, inputs, outputs, `with`, `returns`) but kept the list closed: a project that needs a kind of its own, such as a security scan with a typed `severity`, cannot declare it without changing the package. Story #717 (maintainer request of 2026-11-21) opens the list to project files.

## Options Considered

### Option 1: One data file per kind, `.pair/adoption/tech/kinds/<name>.yaml`

- **Pros**: matches ADR-032 ("a new kind is one data file") and the `.pair/adoption/tech/<dir>/<name>.yaml` layout of workflows and configurations; one kind serves several workflows.
- **Cons**: a new file type to validate.

### Option 2: Inline `kinds:` in the workflow file

- **Pros**: no new directory.
- **Cons**: a kind reused by several workflows is copied; a new workflow key.

### Option 3: An overlay or patch syntax to customize shipped workflows

- **Pros**: smaller edits.
- **Cons**: grammar grows; a project copy and an include (`uses`, #699) already cover override, extend and remove.

## Decision

Choose option 1.

- **Kinds are the shipped list plus project kinds.** A step cites a project kind with the existing `kind` key; no new workflow key.
- **Agent kinds only.** A project kind has `version`, `name`, `skill`, `inputs`, `outputs`, optional `description`, `with`, `escalations`. No `host`, no code `rule`; deterministic checks stay `gate` steps (ADR-036).
- **Reserved names.** Shipped kind names and `loop` cannot be redefined: shipped workflows and host steps read their outputs (`review.verdict`, ...).
- **Same contract.** Results are settled by the common fields and the declared `outputs` through the package's one JSON Schema validator (ADR-032); a keyword outside its subset is refused. The launch message and `with` values follow ADR-032, including the prompt-safety check.
- **Loaded when cited.** Only kinds a workflow cites are read and validated; no `kinds/` directory means shipped kinds only. A refusal names file, line, key and fix.
- **Frozen with the run.** The host copies the cited kind files into the run directory; a resume uses the copies and warns when the project file changed.
- **One resolver.** `kindOf(name)` replaces the closed lookup; `KindName` is a string.

## Consequences

### Benefits

- A project adapts pair without changing the package.
- Customizing a shipped workflow needs no new syntax: override = a project file of the same name, extend = `uses`, remove = edit the copy.

### Trade-offs and Limitations

- Kind lookup is process-wide while a workflow is validated and run (one workflow per process); hosts that run several at once need explicit threading.
- A kind that needs `$ref`/`oneOf` needs a real validator (ADR-032).
- Kinds from a registry or plugins, and configuration by risk tier, are out of scope.
