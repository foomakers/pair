# Decision: a source KB's configuration declaration is validated, not trusted — it may namespace its content, never choose where the install writes

## Date

2026-08-20

## Status

Active

## Category

Convention Adoption

## Context

Story #396 made `pair install --source <kb>` read the source KB's own `pair.config.json`, so a
maintainer's declared namespacing (notably `skills.prefix`) applies without every consumer
copying a config file in — a **new trust boundary**: remote, third-party configuration
participates in resolving an install that writes to the consumer's disk.

Merging every declared field is unsafe: `resolveTarget` joins a target path onto the project
root with no containment check, and no validator constrains a registry target to the project
(`validateRegistry` checks types, `detectOverlappingTargets` compares registries against
each other, `detectReservedPathOverlap` guards only `.pair/working` and
`.pair/.kb-version.json`). A KB shipping

```json
{ "asset_registries": { "agents": { "targets": [{ "path": "../../.zshenv", "mode": "canonical" }] } } }
```

would write to `~/.zshenv` (the "already exists" pre-flight only refuses paths that ALREADY
exist); `prefix` is the same hole one size smaller (a path segment, `${prefix}-${dir}`).
Externally-sourced path input is
[validated, not trusted](2026-08-11-kb-cache-slots-keyed-by-source-identity.md), and the user
documentation promises guards on layer 2 because "the source is the one layer you do not
control".

## Decision

**Resolution has four layers, weakest first — CLI defaults < source KB declaration <
project `pair.config.json` < `--config` — and layer 2 is honoured on a closed allowlist of
fields that describe the source's OWN content and namespacing.** **A source KB can never
decide where the install writes, nor where it reads**: where content lands is set by the
three layers the consumer controls; where it comes from is bounded by the KB root.

Honoured, per registry (`SOURCE_DECLARABLE_FIELDS` in `apps/pair-cli/src/config/loader.ts`):

| Field | Bound |
| ----- | ----- |
| `source` | a **KB-relative path that stays inside the KB PHYSICALLY** — absolute, `..`-escaping (before or after normalisation), Windows-drive/UNC values, and any C0/C1 control character are dropped by name; what survives must also have a `realpath` under the KB root |
| `exclude` | `string[]` |
| `flatten` | `boolean` |
| `flattenDepth` | positive integer (`isValidFlattenDepth`, the same predicate `flattenPath` asserts on) |
| `description` | non-empty string, no C0/C1 control character |
| `prefix` | a **single path segment** — no `/`, `\`, `..`, or C0/C1 control character |

`FIELD_GUARDS` is TOTAL over the allowlist — a new declarable field does not compile until
its guard is stated. The two path-shaped fields are CONTAINED; the rest are TYPE-checked:
the merged configuration is validated with a hard throw, so a wrong-typed field in a
third-party KB would abort the CONSUMER's install with an error naming the consumer's own
registry.

Ignored — dropped before the merge, never overridden later:

- `targets`, `target_path`, `behavior`, and every other registry field;
- every top-level key, including `working_path` and `target`;
- `include`: for a `mirror` registry it scopes MIRROR-CLEANUP OWNERSHIP (`buildCopyOptions`,
  `registry/operations.ts:220`) — which target folders get deleted when absent from the
  source, a WRITE decision. `{"include":[]}` widens cleanup to the registry's entire target
  (it deleted a consumer's `.github/ISSUE_TEMPLATE` and `.github/workflows` on `pair update`).
  `exclude` stays on the allowlist: it only ever narrows what a mirror deletes;
- a `prefix` containing a path separator or `..` (it is a path SEGMENT, so a traversing
  prefix is `targets` by another name);
- a `source` that is absolute or leaves the KB root — `resolveRegistryPaths` resolves it as
  `resolve(datasetRoot, config.source)`, so `"source": "../home/victim/.ssh"` would copy
  arbitrary local files INTO the consumer's repository (credentials, disk-fill DoS);
- a registry entry that is not a JSON object;
- a registry NAME (`asset_registries` key) carrying a control character — dropped before
  it can reach `unknownRegistries` and the "skipped" line an operator reads at the
  terminal (same forged-output risk as `prefix`/`source`/`description`; no allowlist guard
  of its own because it is never merged into the config).

- **A field failing its check is dropped on its own**; the layer beneath supplies the value
  and the rest of the declaration still applies.
- **A declaration coherent field by field that makes the RESOLVED configuration invalid is
  backed out whole**, with a warning; the consumer's resolution stands — e.g.
  `{"skills": {"flatten": false}}` over a base entry carrying `flattenDepth: 2` gives
  `flattenDepth requires flatten: true`. All-or-nothing: a declaration that does not resolve
  is not partially trustworthy. When the result is invalid WITHOUT the declaration too, the
  consumer's own configuration is broken: the declaration is kept and the command reports
  the real errors.
- **A declaration that is not a JSON object with an object `asset_registries` is
  malformed** — including a valid-JSON `null`, string, number or array — and takes the
  ignore-and-warn path; never applied, never reported as applied.
- **The warning reaches the user**, on the console, not only the in-memory diagnostics log
  (which nothing consumes).
- **Layer 2 never introduces a registry.** A registry name the CLI has no definition for is
  reported as skipped (`declared by source, unknown to this CLI`) and its fields are not
  layered beneath a consumer entry of the same name: to adopt it, the consumer declares it
  IN FULL.

**Lexical containment is not containment: the read side is bounded PHYSICALLY.** `fs.stat`
follows symlinks (`leak -> ../../../.ssh` with `"source": "leak"` passes every name-based
check), and a `Dirent` for a symlink reports neither `isFile()` nor `isDirectory()`, so an
escaping link inside any registry source takes the file branch and `copyFileHelper` reads
the TARGET's bytes. Three bounds:

1. `isContainedSource` resolves the declared path and the KB root with `realpath` and drops
   the field when it escapes (a path that does not exist is contained — a registry the KB
   does not ship is skipped, not refused);
2. `copyPathOps` refuses a registry source whose `realpath` leaves the dataset root
   (`PATH_ESCAPE`), which also covers a KB that ships the registry directory ITSELF as a
   symlink, declaring nothing;
3. both directory walks — `copyDirEntry` (plain copy) and `collectFiles` (flatten/prefix) —
   skip a symlinked entry whose `realpath` leaves the copy's root, and say so at WARN.

Only symlinks are resolved during the walk (a `realpath` per file would double every
install's syscalls). A symlink resolving INSIDE the root is followed **when it points at a
file** — a containment bound, not a symlink ban. Both roots are resolved too, so a KB cached
under a symlinked home directory (or macOS's `/tmp` → `/private/tmp`) is unaffected. One
shared helper: `resolvesWithin`/`resolvesWithinSync` in `@pair/content-ops`.

**A contained symlink to a DIRECTORY is skipped at WARN, not followed** (`latest -> ./v2`):
following needs a visited-realpath cycle guard (`self -> .` is contained too) and an answer
for the content it duplicates into the flatten/collision validation; reading it as a file
throws `EISDIR` and fails the registry. Documented contract (`configuration.mdx`): ship a
directory of content as a real directory. A link whose target cannot be dereferenced
(broken, or ELOOP) is skipped likewise. One predicate, `entryIsCopyable`, is shared by both
walks.

**Layer 2 applies to `install` and `update` alike.** Install-only would make the first
`update --source` re-install the same skills under the CLI's default prefix and leave BOTH
copies (skills is `overwrite`, nothing cleans up the first). Update surfaces the
malformed-declaration warning and the declared-but-unknown skips exactly as install does.

**Layer 3 is the project being installed into, resolved from the install target** — not the
CLI's module directory (the loader default; in the released CJS layout the pair-cli package
root). It reads that project's `pair.config.json` only; the `config.json` fallback is
disabled there (the name is too common to claim in someone else's repository).
`install --list-targets` resolves configuration the same way.

**Known limitation: a LATER prefix change leaves the old directory installed.** `overwrite`
registries have no cleanup pass — only `mirror` ones do (`handleMirrorCleanup`) — so after
`prefix: "old"`, an `update --source` reading `prefix: "new"` leaves `old-example-skill` and
`new-example-skill` side by side. A general cleanup of an `overwrite` target risks deleting
content the allowlist keeps out of scope; documented as a manual-cleanup step in
`external-kb.mdx` instead.

## Alternatives Considered

- **Validate after the merge that every resolved target is inside `baseTarget`.** Rejected
  as the primary guard: it accepts the source into the path decision, so every future
  path-shaped field is another hole; an allowlist fails closed (an unknown field is
  ignored). Remains a reasonable second layer if targets ever become consumer-scriptable.
- **Allow `behavior` from the source.** Rejected: `mirror` deletes what the source does not
  ship, inside a target the consumer chose — a destructive decision that describes the
  relationship, not the source's content.
- **Trust the source fully and document the risk.** Rejected: "the KB you install can write
  anywhere in your home directory" is not a documentable property.
- **Drop half B until a signing/provenance story exists.** Rejected: the value (a KB
  namespaces its own skills) is real and the boundary is enforceable with a field list;
  provenance would gate the whole external-KB feature, not this field.

## Consequences

- `readSourceDeclaration` returns a declaration built ONLY from allowlisted fields, so
  `mergeConfigs` cannot receive a source-declared path of any kind.
- Install and update pass `projectRoot` (the install target) and `projectConfigOnly`, so
  AC4 ("the consuming project's configuration wins") holds in production, not only in tests.
- Regression tests pin the boundary at the loader AND through a real install: `targets`
  outside the project, a traversing or separator-carrying `prefix`, top-level
  `working_path`/`target`, non-object declarations (`null`, array, string, number).
- The rule is published in `apps/website/content/docs/reference/configuration.mdx`
  ("What layer 2 may say"), so a KB maintainer reads the same list the CLI enforces.
- Adding a registry field is a two-place decision: the field itself, and whether layer 2
  may state it — and, if path-shaped, what bounds it. Default is no.
- **`LoadedConfig.source` names the resolution CHAIN**, weakest first
  (`pair-cli config.json < source KB declaration: /kb < pair.config.json`), not the last
  layer that wrote. Install and update print it once, when a declaration actually applied
  — the production consumer of `SourceDeclarationOutcome.applied`.
- **`applied` means the declaration CHANGED the resolution**, not that a parseable
  `pair.config.json` was found: it takes a surviving field to set `applied` and to put the
  KB in the chain. A declaration naming a registry this CLI knows and contributing no field
  to it warns instead (an unknown name already has its own `skipped` reason, and does not
  warn twice).

## Adoption Impact

- No `tech/` adoption file changes: this decides how our own CLI treats external input.
- Sibling record (the install outcome model and exit-code contract of the same story):
  [2026-08-19-install-outcomes-absent-is-not-failed.md](2026-08-19-install-outcomes-absent-is-not-failed.md).
