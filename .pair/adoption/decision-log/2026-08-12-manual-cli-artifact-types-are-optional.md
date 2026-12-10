# Decision: the manual CLI artifact ships without type declarations, and says so

## Date

2026-08-12

## Status

Active

## Category

Tooling Preference

## Context

`scripts/workflows/release/package-manual.sh` builds the manual (zip) release artifact for `@pair/pair-cli` and, as its last packaging step, runs `dts-bundle-generator` to emit `bundle-cli/index.d.ts`. Against this repo's current TypeScript the generator dies with `TypeError: Cannot read properties of undefined (reading 'getCurrentDirectory')`; the script printed `Warning: dts-bundle-generator failed, skipping types` and continued. Since story #400 put the smoke suite in CI, `00-create-install-package.sh` — a `✅ PASS` scenario — publishes that failure in **every** PR's job log: a tolerated warning inside a green row, the shape #400 exists to remove.

Two facts settle whether the artifact ships types at all. Its entry point is `bin/pair-cli` (a shell wrapper over `bundle-cli/index.js`); it is installed and **executed**, never `import`ed — nothing in the smoke suite, the install docs or the release flow consumes it as a library. And the emitted `package.json` set `types: 'bundle-cli/index.d.ts'` **unconditionally**, before the generator ran — so on every failure the artifact advertised a file it did not contain.

## Decision

**The manual CLI artifact deliberately does not ship bundled type declarations.** `index.d.ts` is a best-effort nicety, not part of the artifact's contract: `bin/pair-cli` + `bundle-cli/index.js` + docs.

Implemented in `package-manual.sh`:

1. The generator step stays **best-effort** and its message states the outcome as intended: `Note: type declarations not bundled — the manual artifact is an executable CLI (bin/), not an importable library, so types are optional here.`
2. The emitted `package.json` **omits `types`** whenever `bundle-cli/index.d.ts` is absent (present exactly as before when generation succeeds). The packaging smoke scenario (`00-create-install-package.sh`) asserts it: it fails if `package.json` declares `types` while the file is absent, or vice versa.
3. The `dts-bundle-generator` incompatibility is **not** fixed here: a known upstream/TS-version breakage on an optional output. Making it fatal would turn an optional nicety into a release blocker.

## Alternatives Considered

- **Fix `dts-bundle-generator` and keep types in the contract**: rejected — the artifact has no importable entry point, so the `.d.ts` has no reader, and once in the contract its next breakage becomes a release blocker.
- **Make the failure fatal (`exit 1`)**: rejected — it blocks the manual release on an output nobody uses.
- **Leave the warning as-is**: rejected — a tolerated warning inside a green row, printed on every PR, and `types` kept pointing at a missing file (a real artifact defect).
- **Drop the `dts-bundle-generator` step entirely**: rejected for now — when the generator works it produces a harmless nicety; best-effort keeps it available without promising it.

## Consequences

- Nothing about the executable path changes.
- If the artifact ever gains an importable entry point, this decision must be revisited **first**: types would move into the contract and the generator failure would become a genuine defect.

## Adoption Impact

- `.pair/adoption/tech/infrastructure.md` — records the manual CLI artifact's contract (executable, not importable; no bundled type declarations) alongside the other release/deploy facts.
- No change to `tech-stack.md`: `dts-bundle-generator` stays a dev dependency, used best-effort.
