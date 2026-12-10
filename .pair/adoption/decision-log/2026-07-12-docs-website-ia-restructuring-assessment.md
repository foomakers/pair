# Docs Website — Information Architecture Assessment

**Scope:** `apps/website/content/docs/**` (69 `.mdx` pages, 12 sections + root), navigation (`meta.json` files), cross-links, entry points, and drift risk vs. the knowledge base.
**Framework:** Fumadocs (`fumadocs-core`/`fumadocs-mdx`/`fumadocs-ui`) on Next.js — nav is folder-based, ordered by per-folder `meta.json`; a folder without an `index.mdx` is sidebar-only (its direct URL 404s).
**Status:** Proposal only. Recommendation: **Option A** (targeted consolidation, see below).

---

## 1. Current-state inventory

```text
content/docs/
├── index.mdx                     1 page   "Welcome" — thin (15 lines), no outbound links
├── getting-started/              5 pages  What is pair?, Quickstart, + solo/team/org variants
├── developer-journey/            5 pages  The 4-level process lifecycle (induction → execution)
├── concepts/                     7 pages  SDLC, KB, skills, adoption files, canonical states,
│                                          agent integration, llms.txt — NO index.mdx
├── customization/                5 pages  Adopt → customize (team) → publish (org) → templates
├── integrations/                 6 pages  One page per AI agent
├── pm-tools/                     4 pages  One page per PM backend
├── guides/                       7 pages  Grab-bag: cli-workflows, install-from-url, customize-kb,
│                                          adopter-checklist, packaging, troubleshooting,
│                                          update-link — NO index.mdx
├── migrations/                   2 pages  Version-jump prompts (v0.4→v0.5)
├── tutorials/                    7 pages  End-to-end walkthroughs
├── reference/                   10 pages  cli/ (commands, examples), specs/ (2), catalogs (2),
│                                          kb-structure, configuration, quality-model,
│                                          skill-management — NO index.mdx (nor cli/, specs/)
├── support/                      3 pages  index, general-faq ("FAQ"), faq ("Installation FAQ")
└── contributing/                 7 pages  Dev setup, architecture, writing skills/guidelines/
                                           migration pages, release process
```

Root `meta.json` orders 13 entries in two groups (learn: getting-started → pm-tools; use/reference: guides → contributing) separated by `---`.

Entry points: the landing page links to `/docs`, `/docs/customization/team`, `/docs/customization/organization` (`app/(landing)/`). `llms.txt` / `llms-full.txt` come from the source loader (`lib/get-llm-text.ts`) and follow the tree.

Staleness gate (`apps/website/lib/docs-staleness-check.ts`) covers only: skill count + skill rows in `reference/skills-catalog.mdx`, command anchors in `reference/cli/commands.mdx`, `pair-cli <cmd>` references in `tutorials/*.mdx`.

---

## 2. Findings

| # | Severity | Lens | Finding |
|---|----------|------|---------|
| F1 | Major | Findability | **`/docs` root is a dead end.** `index.mdx` has zero links; the landing CTA points here. The real overview is `getting-started/index.mdx`. |
| F2 | Major | Findability | **8 broken internal links to index-less section URLs.** `/docs/concepts` ← `tutorials/index.mdx`, `first-project.mdx`, `existing-project.mdx`; `/docs/guides` ← `tutorials/index.mdx`, `first-project.mdx`, `team-setup.mdx`, `enterprise-adoption.mdx`; `/docs/reference` ← `tutorials/index.mdx`. |
| F3 | Major | Consistency / Audience fit | **`guides/` is a grab-bag** spanning three audiences: adopter recipes (`customize-kb`, `adopter-checklist`), KB-publisher ops (`packaging`, `install-from-url`, `update-link`), CLI usage (`cli-workflows`), support (`troubleshooting`). No index, no principled rule vs. `customization/` or `reference/`. |
| F4 | Major | Redundancy | **Overlapping troubleshooting/FAQ.** `support/faq.mdx` ("Installation FAQ", 361 lines) and `guides/troubleshooting.mdx` (236 lines) both cover permissions, Node version, PATH, with different fixes (npm-permissions vs. nvm). Guaranteed drift. |
| F5 | Major | Redundancy / Staleness | **Hardcoded skill counts drifted; the gate doesn't see them.** Actual 35. Docs say **30** (`getting-started/index.mdx:18`), **32** (`developer-journey/index.mdx:43,120`, `developer-journey/execution.mdx:123`, `reference/kb-structure.mdx:124`), **34** (`reference/guidelines-catalog.mdx:160`). |
| F6 | Major | Findability / Consistency | **Duplicate sidebar titles.** "Team Setup" twice (`getting-started/quickstart-team.mdx`, `tutorials/team-setup.mdx`); quickstart triad (solo/team/org) and tutorial triad (first-project/team-setup/enterprise-adoption) are parallel (quick vs. deep) but titles don't say which. |
| F7 | Major | Redundancy | **KB packaging documented twice:** `guides/packaging.mdx` (125 lines) and "Package for Distribution" / "Verify Your Package" in `customization/organization.mdx` (221 lines). |
| F8 | Minor | Redundancy | `guides/customize-kb.mdx` (63 lines) restates `customization/team.mdx` (identify → override → verify). Fine as recipe, wrong as sibling section. |
| F9 | Minor | Consistency | **Inverted FAQ naming.** `support/faq.mdx` titled "Installation FAQ"; `support/general-faq.mdx` titled "FAQ". |
| F10 | Minor | Consistency | Sidebar "Developer Journey" vs. index title "Process Lifecycle". |
| F11 | Minor | Consistency | 8 sections have an index; `concepts/`, `guides/`, `reference/` (and `reference/cli/`, `reference/specs/`) don't. Root cause of F2. |
| F12 | Minor | Findability | `concepts/llms-txt.mdx` has zero inbound links. |
| F13 | Minor | Consistency / Growth | **CLI docs split across sections.** `guides/cli-workflows.mdx` (305 lines) and `guides/update-link.mdx` (338 lines) sit outside `reference/cli/`; `reference/skill-management.mdx` (272 lines) is half explanation, half reference. |
| F14 | Minor | Growth | **New content has no principled home**; task-oriented pages default to `guides/`. 13 top-level entries is the upper bound of scannable. |

Fine, do not touch: `integrations/`, `pm-tools/`, `migrations/` (one page per item), `contributing/`, `tutorials/`, `developer-journey/` content, the two-group sidebar split.

---

## 3. Proposed target structure (Option A — recommended)

**Principle:** keep the 11 working sections; dissolve `guides/` into the sections its pages belong to; make every section URL resolvable; merge the two duplication hotspots.

```text
content/docs/
├── index.mdx                     REWRITE: real hub — cards to the 4 journeys + top tasks (F1)
├── getting-started/
│   ├── index.mdx, quickstart.mdx keep
│   ├── quickstart-solo.mdx       keep — retitle "Quickstart: Solo"
│   ├── quickstart-team.mdx       keep — retitle "Quickstart: Team"      (F6)
│   ├── quickstart-org.mdx        keep — retitle "Quickstart: Organization"
│   └── checklist.mdx             ← guides/adopter-checklist (post-setup verification)
├── tutorials/                    unchanged (7 pages); fix /docs/guides, /docs/concepts, /docs/reference links (F2)
├── concepts/
│   ├── index.mdx                 NEW: one-paragraph map of the 7 concepts (F2/F11)
│   └── …                         7 existing unchanged; llms-txt.mdx gains inbound links from index + kb-structure (F12)
├── developer-journey/            unchanged — title "Process Lifecycle" everywhere (F10)
├── customization/                single home of the KB lifecycle
│   ├── index.mdx, adopt.mdx      keep
│   ├── install-from-url.mdx      ← guides/install-from-url
│   ├── team.mdx                  keep — absorbs guides/customize-kb as "Quick recipe"
│   ├── organization.mdx          keep — absorbs guides/packaging (dedupe, layout-modes as subsection) (F7/F8)
│   └── templates.mdx             keep
├── integrations/                 unchanged (6)
├── pm-tools/                     unchanged (4)
├── ─── (separator)
├── reference/
│   ├── index.mdx                 NEW: what's in reference, links to catalogs/specs (F2/F11)
│   ├── cli/
│   │   ├── commands.mdx          keep (staleness-gate anchor — path frozen)
│   │   ├── examples.mdx          keep
│   │   ├── workflows.mdx         ← guides/cli-workflows (F13)
│   │   └── update-link.mdx       ← guides/update-link
│   ├── specs/                    unchanged (2)
│   └── …                         6 existing unchanged; skills-catalog.mdx path frozen (gate anchor)
├── migrations/                   unchanged (2)
├── support/
│   ├── index.mdx                 keep (update quick links)
│   ├── general-faq.mdx           keep URL, remains "FAQ" (rename to `faq` deferred; F9 accepted as cosmetic)
│   └── troubleshooting.mdx       NEW: merge of guides/troubleshooting + support/faq (F4/F9)
└── contributing/                 unchanged (7)
```

`guides/` is **deleted**. Nav 13 → 12 entries. Proposed root `meta.json` order: `index, getting-started, tutorials, concepts, developer-journey, customization, integrations, pm-tools, ---, reference, migrations, support, contributing` (tutorials promoted: learn path, not appendix). Fix stale skill counts in `getting-started/index.mdx`, `developer-journey/index.mdx`, `developer-journey/execution.mdx`, `reference/kb-structure.mdx`, `reference/guidelines-catalog.mdx` (F5). `reference/skill-management.mdx` explanation/reference split deferred (low value).

Nothing is deleted outright: 7 moves/merges, 3 new pages (+ root rewrite), 60 keeps. Every changed URL gets a redirect.

---

## 4. Alternatives considered

- **Option B — hygiene only**: fix F1, F2, F5, F6, F10, F11, F12 without moving pages (rewrite root hub; add `concepts/index.mdx`, `guides/index.mdx`, `reference/index.mdx`; fix counts + extend gate; retitle quickstarts); merge only FAQ/troubleshooting (F4, active drift). Pro: one redirect, ~1 day, no URL churn. Con: grab-bag and packaging/customize-kb duplication (F3, F7, F8, F13) remain; a `guides/index.mdx` legitimizes the grab-bag.
- **Option C — full Diátaxis re-org** (Tutorials / How-to / Explanation / Reference): textbook IA, but every URL changes (69-entry redirect map), churning landing page, e2e tests, external links, `llms.txt` consumers; sections already map ~1:1 onto Diátaxis, the only offender is `guides/`. Cost far exceeds benefit.

**Recommendation: Option A.** Removes every Major finding, changes 7 URLs, leaves ~70% of the tree untouched. Option B batch 1 is a strict subset of A, so deferring wastes nothing.

---

## 5. Migration notes

**Redirects** — add a permanent `redirects()` block to `apps/website/next.config.mjs` (none today):

| From | To |
|---|---|
| `/docs/guides/adopter-checklist` | `/docs/getting-started/checklist` |
| `/docs/guides/cli-workflows` | `/docs/reference/cli/workflows` |
| `/docs/guides/customize-kb` | `/docs/customization/team` |
| `/docs/guides/install-from-url` | `/docs/customization/install-from-url` |
| `/docs/guides/packaging` | `/docs/customization/organization` |
| `/docs/guides/troubleshooting` | `/docs/support/troubleshooting` |
| `/docs/guides/update-link` | `/docs/reference/cli/update-link` |
| `/docs/support/faq` | `/docs/support/troubleshooting` |
| `/docs/guides` | `/docs` (section removed) |

**Cross-link updates** — inbound links into moved pages: `guides/install-from-url` ← 4 (`tutorials/managing-ai-artifacts` ×2, `customization/adopt`, `customization/organization`); `guides/customize-kb` ← 5; `guides/troubleshooting` ← 4; `guides/cli-workflows` ← 3; `guides/update-link` ← 2; `guides/adopter-checklist` ← 1; `guides/packaging` ← 0; `support/faq` ← 5. Plus the 8 broken section links (F2). A repo-wide grep for `/docs/guides` and `/docs/support/faq` catches all.

**Docs-staleness gate** (`apps/website/lib/docs-staleness-check.ts`):

- Unaffected by Option A: its anchors (`reference/skills-catalog.mdx`, `reference/cli/commands.mdx`, `tutorials/`) keep their paths, hence frozen.
- **Extend it** (batch 1): run the `(\d+)\s+(?:pair\s+)?skills` count check across all `content/docs/**/*.mdx`, not just the catalog (F5 becomes a CI failure). Optionally add a dead-internal-link check (resolve `](/docs/...)` against the source loader), which would have caught F2.

**Other touchpoints:** `llms.txt`/`llms-full.txt` regenerate from the loader. `e2e/docs.e2e.test.ts` hardcodes `getting-started/*` URLs (unchanged) but asserts sidebar titles "Solo Setup"/"Team Setup"/"Organization Setup" — update when retitling (batch 1). Landing links survive unchanged.

### Suggested batching (small PRs, each independently shippable)

| Batch | Content | Effort |
|---|---|---|
| 1. Hygiene (no URL changes) | Rewrite root hub; add `concepts/index.mdx` + `reference/index.mdx`; fix 8 broken section links; fix 6 stale skill counts; extend staleness gate; retitle quickstart variants + align developer-journey title; update e2e title assertions; add llms-txt inbound links | ~0.5 day |
| 2. Support consolidation | Merge `support/faq.mdx` + `guides/troubleshooting.mdx` → `support/troubleshooting.mdx`; redirects; update 9 inbound links; update `support/index.mdx` | ~0.5 day |
| 3. Dissolve `guides/` | 4 moves + 2 merges (`customize-kb`→team, `packaging`→organization); delete `guides/meta.json`; redirects; update ~15 inbound links; update root `meta.json` (drop guides, promote tutorials) | ~1 day |
| 4. (Optional, deferred) | Split `reference/skill-management.mdx`; rename `support/general-faq.mdx` → `faq.mdx` | ~0.5 day, skip unless it itches |

Total for Option A: **~2 days** across 3 PRs. Batch 1 alone = Option B, worth doing regardless of the go/no-go on batches 2–3.
