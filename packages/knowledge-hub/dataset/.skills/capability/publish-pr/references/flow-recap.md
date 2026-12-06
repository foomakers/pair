# Pull request flow recap

Choose one flow when the base/head comparison changes a decision, a transition, or a handoff. Compare the implementation on both sides. For each arrow, confirm its condition and destination in the cited source. An editorial change with the same behavior has an unchanged flow. Operational instructions can change a flow even when they are written in Markdown.

Get the current target branch tip and PR head from the adopted code host. Inspect `git diff <base>...<head>` and the numbered source at those revisions. When the base tip differs from the merge base, before-side links point to the merge base and the recap names all three revisions.

## Publisher input

Send JSON on stdin to `scripts/publish-flow-recap.mjs` in the installed publisher skill. The comparison uses full commit SHAs.

| Field   | Value                                                                                                             |
| ------- | ----------------------------------------------------------------------------------------------------------------- |
| `base`  | Current target branch tip                                                                                         |
| `head`  | Pushed commit to publish or refresh                                                                               |
| `recap` | `{ "summary": "...", "diagram": "...", "branches": [...] }`, or `null` after confirming the flow is unchanged     |
| Create  | `body` holds the composed PR text, and `source` is the code host's HTTPS source-link prefix before the commit SHA |
| Refresh | `pr` is the PR number and `repo` is the code-host repository when needed                                          |

The diagram uses a small Mermaid grammar. Start with `flowchart TD`. Write one arrow per line with two spaces of indentation. Use uppercase node IDs and define each node on its first arrow. Boxes use `A["Start"]` and decisions use `B{"Valid?"}`. Use plain-text labels and an optional `|Condition|` on arrows.

```mermaid
flowchart TD
  A["Read live description"] --> B{"Markers unambiguous?"}
  B -->|Yes| C["Compare the proposed section"]
  B -->|No| D["Report ambiguity"]
```

Supply one `{ "side": "head", "path": "src/flow.js", "start": 10, "end": 13 }` citation per arrow, in order. Set `side` to `before` for evidence in the merge base. Each short line range must contain a changed line and substantiate its arrow. The publisher validates syntax and pins the links after the semantic check.

## Publication and refresh

On create, use the body returned by the helper. On refresh, it reads the live comparison and description through the adopted code-host adapter. The exact marker lines `<!-- pair:flow-recap:start -->` and `<!-- pair:flow-recap:end -->` delimit the owned bytes. Identical refreshes perform zero body writes. Adding, replacing or removing a section requires the host to check the expected description and revision pair atomically with the write. GitHub supports creation and read-only refresh checks. Changes on an existing GitHub PR return `invalid` with a diagnostic about the missing write precondition.

Report `invalid` or `ambiguous` with the base, head and reason. These results preserve the live body, including earlier evidence labeled with its original SHAs. Re-read and derive fresh evidence when the comparison moves. If the code-host adapter lacks body support, surface the adapter diagnostic.

## Verification

Run the publisher integration suite from the pair repository.

```sh
pnpm --filter @pair/knowledge-hub exec vitest run dataset/.skills/capability/publish-pr/contracts/flow-recap.eval.test.mjs
```

Replay the [PR #772 comparison](https://github.com/foomakers/pair/compare/2d9130b4eee95076652329b1ea0f1af250eb73d4...02023f22a326ca8e06d7beb5a6fea6c1c1902e48) for discovery's park and resume behavior, root validation and refinement per eligible Draft story. In the delivery PR, expand **View changed flow** and follow each pinned link. Where the host supports guarded refresh, confirm it preserves an edit outside the markers. On GitHub, confirm the refresh reports the limitation and leaves the description intact.
