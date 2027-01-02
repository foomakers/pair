# Tech Stack

## Core languages and scripting

- TypeScript is adopted for all application logic and development.
- TypeScript 7.0.2 is pinned for workspace type checks and TypeScript builds.
- The JavaScript compiler API uses `@typescript/typescript6` 6.0.2 (backed by TypeScript 6.0.3 in the lockfile) for `ts-node`, direct API callers, Next 15 and ncc's TypeScript loader. Oxlint's TypeScript ESLint 8.41.0 compatibility plugin has a scoped 5.4.5 peer. See the [compiler adoption decision](../decision-log/2026-11-26-native-typescript-compiler.md).
- Markdown (CommonMark, .md files) is adopted for documentation and knowledge base files.
- Bash is adopted for scripting and coordination of AI assistant processes (Bash v5.x adopted).

## Platform and models

- Supabase is adopted for database and vector storage in Retrieval-Augmented Generation (RAG) workflows (Supabase v2.x).
- Ollama is adopted for local LLM model execution in RAG workflows (Ollama v0.1.34+).
- For RAG tokenization and embedding we recommend these Ollama models:
  - `llama3` (recommended for general RAG tasks)
  - `phi3` (efficient for embedding and fast inference)
  - `mistral` (compact, efficient for tokenization)

## Monorepo & package management

- pnpm is adopted as the package manager for all workspaces and monorepo management.
- pnpm v10.15.0 is the adopted version for deterministic dependency management.
- Turborepo (`turbo`) is adopted for monorepo task orchestration and caching (turbo v2.5.6).

Use `turbo` from the repository root to run cross-workspace tasks (e.g. `turbo build`, `turbo test`, `turbo lint`).

## Testing

- vitest is adopted as the testing framework for TypeScript and JavaScript codebases (vitest v3.2.4).
- @vitest/coverage-v8 v3.2.4 is adopted for coverage reporting.
- vite-tsconfig-paths v5.1.4 is adopted to enable TypeScript `paths` resolution for Vite and Vitest.
- @testing-library/react and @testing-library/jest-dom are adopted for React component testing (peer dependencies of UI workspaces).
- vitest-axe v1.0.0-pre.5 is adopted for automated accessibility testing in vitest unit tests.
- yaml v2.8.2 is adopted (devDependency) for parsing YAML this repo generates OR consumes — generated YAML sinks are asserted by parsing, never by string-matching (`.pair/adoption/decision-log/2026-07-29-yaml-parser-for-generated-yaml-tests.md`), and the repo's own workflow guards parse the workflow they read rather than re-implementing a reader (`@pair/dev-tools`' `format-workflow-composition`, `.pair/adoption/decision-log/2026-09-01-workflow-guard-rejects-what-it-cannot-read.md`). Declared by `apps/pair-cli` and `@pair/dev-tools`; both are dev-only, nothing ships to an adopting project.
- yaml v2.8.2 is also a runtime dependency of `@pair/workflows`, which parses workflow files with it (YAML 1.2, duplicate keys refused) — [ADR-031](adr/adr-031-workflows-package-and-hosts.md).
- @axe-core/playwright v4.11.1 is adopted for automated accessibility testing in Playwright CT.
- jsdom v25.0.1 is adopted as the DOM environment for vitest unit tests in React/UI workspaces (`apps/website/`, `packages/brand/`).
- Playwright is adopted for E2E and component testing:
  - @playwright/test ^1.50.0 for E2E tests (`apps/website/e2e/`)
  - @playwright/experimental-ct-react ^1.50.0 for component tests (`packages/brand/src/**/*.ct.test.tsx`)

## Runtime & CLI tooling

- Croner v11.1.0 is pinned in `@pair/workflows` to evaluate factory cron expressions in local time or an IANA timezone. See the [factory cron decision](../decision-log/2026-12-30-factory-cron-evaluation.md).
- `@modelcontextprotocol/sdk` 1.32.2 is adopted for the workflow supervisor MCP stdio bridge, in a host-only `@pair/workflows` entry point; the interpreter remains independent. See [ADR-038](adr/adr-038-supervisor-mcp-protocol.md).

- `jsonc-parser` v3.3.1 is pinned as a runtime dependency of `@pair/workflows` for OpenCode skill discovery in the terminal CLI and session bundle. [ADR-031](adr/adr-031-workflows-package-and-hosts.md#opencode-configuration-parsing).
- Postgres 16 stores Fleet hub data. `pg` v8.23.1 is the pinned client in `apps/pair-cli`, with `@types/pg` v8.23.1 for development. [ADR-046](adr/adr-046-fleet-hub-node-http-postgres.md)
- commander v11.0.0 is adopted for CLI command parsing and argument management.
- chalk v4.1.2 is adopted for terminal output colorization.
- @inquirer/prompts v7.5.0 is adopted for interactive CLI prompts in package creation workflows (TypeScript-native, tree-shakeable individual imports).
- ts-node v10.9.2 is adopted for TypeScript execution in scripts.
- dotenv v17.2.1 is adopted for loading environment variables from `.env` files in CLI workflows and release scripts (`apps/pair-cli/`, `scripts/workflows/release/`).

## Markdown & docs processing

- markdown-it v14.1.0 is adopted for Markdown parsing.
- mdast v3.0.0 and @types/mdast v3.0.15 are adopted for Markdown AST types.
- remark-parse v11.0.0 and unified v11.0.5 are adopted for the unified ecosystem.
- @mdx-js/mdx v3.1.1 and remark-gfm v4.0.1 are adopted as `apps/website` devDependencies — the same pair fumadocs resolves — so the docs gate compiles pages with the site's own MDX pipeline to find the repo citations it renders as links (ADL 2026-09-08-repo-citations-are-gated-through-the-site-compiler).
- github-slugger v2.0.0 and mdast-util-to-string v4.0.0 are adopted as `apps/website` devDependencies (alongside the already-adopted remark-parse and unified) so the docs gate computes repo-citation heading anchors exactly as github.com does, offline — see ADL 2026-09-08-repo-citation-anchors-are-githubs-own-slugs.
- @types/markdown-it v14.1.2 is adopted for TypeScript types for markdown-it.

## Website & documentation

- Next.js v15 (App Router) is adopted as the framework for `apps/website/` (pair docs + landing page).
- Fumadocs is adopted as the documentation framework for the website:
  - fumadocs-core v14.7.7
  - fumadocs-ui v14.7.7
  - fumadocs-mdx v11.10.1
- Orama search is adopted for client-side full-text search via the Fumadocs built-in integration (build-time index, browser-only, zero external service).
- next-themes v0.4.6 is adopted for theme management (light/dark mode toggle) in `apps/website/`.
- @types/mdx v2.0.13 is adopted for TypeScript type definitions for MDX content in `apps/website/`.
- PostHog is adopted for anonymous analytics (`posthog-js ^1.350.0`) in cookieless mode (`persistence: 'memory'`): no cookies, no PII, no consent required. Env vars: `NEXT_PUBLIC_POSTHOG_KEY`, `NEXT_PUBLIC_POSTHOG_HOST`.
- Vercel Hobby plan is adopted as the hosting platform for `apps/website/` (static + client-side only). Deployed via Vercel CLI from GitHub Actions (bypasses Hobby plan private org-repo restriction). Production deploy is release-gated: runs only on tag `v*` as a job in `release.yml` (after CLI/KB artifacts). Preview deploys on PRs via `website-preview-deploy.yml` (path-filtered to `apps/website/**` + `packages/brand/**`).

## UI frameworks & libraries

- `apps/fleet-ui` uses Next.js 15 (App Router, static export), React 19 and `@pair/brand`. The CLI serves the files without a Next.js runtime. [ADR-052](adr/adr-052-fleet-ui-static-export.md)
- React is adopted for UI component development (peer dependency: ^18.0.0 || ^19.0.0).
- Tailwind CSS v3.4.17 is adopted for styling (downgraded from v4.0.0 for Vite compatibility).
- PostCSS v8.4.49 is adopted for CSS processing with Tailwind CSS.
- autoprefixer v10.4.20 is adopted for automatic vendor prefix injection.
- Vite v6.0.7 is adopted as the build tool and dev server for UI packages.
- @vitejs/plugin-react v4.3.4 is adopted for React Fast Refresh and JSX transformation.
- Plus Jakarta Sans is adopted as the primary sans-serif typeface (loaded via Google Fonts).
- JetBrains Mono is adopted as the monospace typeface for code and technical content (loaded via Google Fonts).

## Linting & formatting

- Oxlint v1.95.0 runs JavaScript and TypeScript linting through the shared base and React profiles.
  - oxlint-plugin-eslint v1.95.0 supplies core rule implementations where native behavior differs.
  - @typescript-eslint/eslint-plugin v8.41.0 supplies selected TypeScript compatibility rules.
  - eslint-plugin-react v7.37.2, eslint-plugin-react-hooks v5.1.0 and eslint-plugin-jsx-a11y v6.10.2 supply the React profile.
- Formatting and duplication checks:
  - prettier v3.6.2 (configured via workspace `tools/prettier-config`)
  - markdownlint-cli v0.47.0 (configured via workspace `tools/markdownlint-config`, wired into `pnpm quality-gate` via `mdlint:check` only — the write-mode `mdlint:fix` is reachable through `pnpm format`, never from the gate)
  - jscpd v5.0.12 (copy/paste duplication scanner, configured via `.jscpd.json`, wired into `pnpm quality-gate` via `dup:check`; current threshold 5% — baseline ~1.4%)

## Git hooks

- husky v8.0.0 is adopted for managing Git hooks and automation.

## Bundling & packaging

- ncc (`@vercel/ncc`) is adopted for creating self-contained Node.js bundles.
- dts-bundle-generator is adopted to generate TypeScript definition files for bundles.
- zip is adopted as the archive creation utility for packaging release artifacts.
- sha256sum / shasum are adopted for checksum generation and verification.
- adm-zip is adopted for ZIP archive extraction during CLI KB installation and read-only Claude plugin ZIP inspection in `@pair/workflows`.

## Release & versioning

- changesets (`@changesets/cli`, changelog via `@changesets/changelog-github`) is adopted for version management and changelog generation: one changeset per PR, releases dispatched via `pnpm release <pre|rc|final>` (ADL 2026-10-14-release-is-dispatched-with-a-changeset-per-pr).
- changesets v2.29.7 is the adopted version for workspace release workflows and CI pipelines.

---

- Prettier and Oxlint must be used via the respective workspace packages in [tools/prettier-config](../../tools/prettier-config) and [tools/oxlint-config](../../tools/oxlint-config).
- Application workspaces use the shared tool packages and the commands documented in their READMEs.

All technology choices must follow these adopted standards. For process and rationale, see [way-of-working.md](../../way-of-working.md).
