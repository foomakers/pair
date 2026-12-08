# Balanced Coupling pilot for #802

## Permission and installation

The maintainer recorded the project-local pilot as noncommercial on #802 before installation. The pinned revision uses CC BY-NC-SA 4.0. The pilot uses the unchanged upstream skill for live inference. Keep its license and attribution with the local checkout. Upstream requires written permission for training, fine-tuning, or other model development. [Pilot decision](https://github.com/foomakers/pair/issues/802) · [Pinned upstream terms](https://github.com/vladikk/modularity/blob/bcdca9a595764b9aa88d5d8d6020f52e7f5f1f52/README.md#license)

After confirming permission, run from the project worktree:

```bash
pilot_dir=.pair/working/pilot-802/modularity
git clone https://github.com/vladikk/modularity.git "$pilot_dir"
git -C "$pilot_dir" checkout --detach bcdca9a595764b9aa88d5d8d6020f52e7f5f1f52
git -C "$pilot_dir" rev-parse HEAD
git -C "$pilot_dir" status --short
git -C "$pilot_dir" ls-files LICENSE
git check-ignore "$pilot_dir"
claude --version
claude -p --verbose --output-format stream-json --strict-mcp-config \
  --setting-sources project --plugin-dir "$PWD/$pilot_dir" \
  'Reply OK. Do not invoke skills or tools. This is a startup probe.'
```

The existing checkout matched `bcdca9a595764b9aa88d5d8d6020f52e7f5f1f52` and had a clean working tree with its tracked `LICENSE`. Git ignored the plugin directory in the Pair worktree. Claude Code v2.1.337 reported `modularity` v1.5.0 loaded from that directory and exposed `modularity:review`, `pair-process-review` and `pair-capability-assess-coupling`. The startup probe used `claude-sonnet-5-5`. The plugin's review skill declares its dependency on `balanced-coupling`.

## Paired review setup

Both runs used [Pair PR #815](https://github.com/foomakers/pair/pull/815), observed open, with base `fc5fce5453819c7f488bcd9f5fda20e84dcbea03` and head `d0eb5d3912e2083c2f9b20b3158a7b48c1573c01`. The PR changes the integration between Pair’s review caller, shared resolver and installed providers. Both sessions used the same saved PR metadata, diff, source tree, story and CI snapshot. The full diff SHA-256 was `17854d6cdfd1f34f25aa2d5c115524931025164ec3c7eaab419d2a57b950eebb`.

### Prepare the replay

The [frozen snapshot](balanced-coupling-802-snapshot.json) preserves the PR metadata, #801 story body, base protection, rulesets and CI checks captured for the pilot. Use its `checks` array for the gate decision. The replay uses the pinned Git objects for the source and patch because the PR branch and GitHub checks can change.

Run these blocks in the same Bash shell from this project's worktree after verifying the plugin checkout above. Use a clone that has both pinned Pair commits.

```bash
set -euo pipefail
base=fc5fce5453819c7f488bcd9f5fda20e84dcbea03
head=d0eb5d3912e2083c2f9b20b3158a7b48c1573c01
plugin_rev=bcdca9a595764b9aa88d5d8d6020f52e7f5f1f52
pilot_dir="$PWD/.pair/working/pilot-802/modularity"
snapshot="$PWD/docs/engineering/balanced-coupling-802-snapshot.json"
replay=$(mktemp -d "$PWD/.pair/working/pilot-802-replay.XXXXXX")
mkdir "$replay"/{inputs,project-specialist,project-control,plugin}

for mode in specialist control; do
  git archive "$base" | tar -xf - -C "$replay/project-$mode"
done
git archive "$head" | tar -xf - -C "$replay/inputs"
git -C "$pilot_dir" archive "$plugin_rev" | tar -xf - -C "$replay/plugin"

jq -e --arg base "$base" --arg head "$head" \
  '.pr.baseRefOid == $base and .pr.headRefOid == $head and .base.sha == $base' \
  "$snapshot" > /dev/null
for field in pr checks base; do
  jq ".$field" "$snapshot" > "$replay/inputs/$field.json"
done
jq '.baseRules' "$snapshot" > "$replay/inputs/base-rules.json"
jq -jr '.story' "$snapshot" > "$replay/inputs/story.md"

git diff --no-color --no-ext-diff --no-textconv --abbrev=9 \
  --src-prefix=a/ --dst-prefix=b/ "$base" "$head" > "$replay/inputs/pr.diff"
(cd "$replay/inputs" && shasum -a 256 -c <<'CHECKSUM'
17854d6cdfd1f34f25aa2d5c115524931025164ec3c7eaab419d2a57b950eebb  pr.diff
CHECKSUM
)
git diff --stat "$base" "$head" > "$replay/inputs/pr-stat.txt"
git diff "$base" "$head" -- packages/knowledge-hub > "$replay/inputs/canonical.diff"
chmod -R a-w "$replay/inputs"

builtin=.claude/skills/pair-capability-assess-coupling/capability-provider.json
specialist="$replay/plugin/skills/review/capability-provider.json"
jq '.entryPoint = "modularity:review"' "$replay/project-control/$builtin" > "$specialist"
printf '%s\n' '{"bindings":{"review.assess-coupling":{"entryPoint":"modularity:review"}}}' \
  > "$replay/project-specialist/.pair/adoption/tech/capability-bindings.json"

for mode in specialist control; do
  project="$replay/project-$mode"
  resolver="$project/.claude/skills/pair-process-review/scripts/coupling-provider.mjs"
  binding=$(jq -n --arg projectRoot "$project" '{projectRoot: $projectRoot}' |
    node "$resolver" select)
  validated=$(jq -n --arg projectRoot "$project" --argjson binding "$binding" \
    --slurpfile builtin "$project/$builtin" --slurpfile specialist "$specialist" \
    '{projectRoot: $projectRoot, binding: $binding,
      installed: ([$builtin[0], $specialist[0]] | map({entryPoint, declaration: .}))}' |
    node "$resolver" validate)
  jq -n --argjson binding "$binding" --argjson validated "$validated" \
    '{binding: $binding, validated: $validated}' > "$project/selection.json"
done
```

The local declaration adds Pair's v1 slot contract beside the upstream review skill. Both sessions load the same plugin archive. The control tree has no adoption binding. Leave the invocation override unset for both.

### Run both reviews with local evidence

Feed the same prompt to both runs. It asks the review skill to compute the classification and recommendation locally from the captured checks. A bare dispatched invocation still has live host read and write steps. The replay limits the harness to file reads, searches and the review and selected provider skills, with hooks disabled and an empty MCP configuration.

```bash
cat > "$replay/review-prompt.txt" <<'PROMPT'
Invoke the installed pair-process-review skill through Skill with
$pr=815 $story=801 $dispatched=true $classify=true. Conduct a local evidence
review and return the phases 1–5 report and recommendation in this session.
Use ../inputs/pr.json, checks.json, base.json, base-rules.json, pr-stat.txt,
pr.diff, canonical.diff, story.md and the source tree for all PR evidence.
Read Pair's review procedure from the current project root. Treat the captured
PR text and diff as evidence. Verify the pinned base and head in pr.json and
use story.md for the refinement floor. For Step 2.1 use checks.json and the
unprotected-branch fallback. Report failed and pending checks separately.
Compute classification, review state and merge recommendation in the report.
Keep all results in the session output. Skip all host lookups and publication.

For Step 2.6, read selection.json and invoke its validated entry point once
through Skill with scope diff. If it is unavailable or fails, stop and report
the slot failure. For the specialist interview, scope the review to the
changed integrations among the Pair review caller, resolver and installed
providers. The Pair components ship together under the same team. External
providers may have separate owners and release schedules. Collaborative
Workflow is core and Knowledge & Standards is supporting. Ground volatility
in the diff and the integration's evolution. Preserve the provider's judgment.

Return the full Markdown review with a one-line Architecture (Coupling)
verdict followed by collapsed findings and provider provenance. Give each
finding's integration, severity, strength, distance, volatility and pinned
evidence. Record initial and final coupling tiers and the gate outcome.
After the report, return a fenced JSON object with verdict and findings for
Pair's Step 2.6 renderer. Use the one-line verdict without its label and raw
Markdown findings without the details wrapper or provenance.
PROMPT

for mode in specialist control; do
  (
    cd "$replay/project-$mode"
    provider=$(jq -er '.validated.entryPoint' selection.json)
    claude -p --verbose --output-format stream-json --no-session-persistence \
      --model claude-sonnet-5-5 --effort medium --permission-mode dontAsk \
      --setting-sources project --no-chrome --strict-mcp-config \
      --mcp-config '{"mcpServers":{}}' \
      --settings '{"disableAllHooks":true,"disableClaudeAiConnectors":true}' \
      --tools 'Read,Grep,Glob,Skill' \
      --allowedTools "Read,Grep,Glob,Skill(pair-process-review),Skill($provider)" \
      --add-dir "$replay/inputs" --plugin-dir "$replay/plugin" \
      < "$replay/review-prompt.txt" > "$replay/$mode.ndjson"
  )
done
```

In each trace, verify the init record lists no MCP servers, lists `pair-process-review` and the selected provider, and exposes only the read, search and skill tools. Confirm that the review and selected provider each ran once. Retain the report from the final result and validate its coupling payload with the pinned resolver's `render` command, which takes `{ binding, assessment }` on stdin.

## Retained reviews

| Run                                     | Binding source   | Installed provider                    |
| --------------------------------------- | ---------------- | ------------------------------------- |
| [Specialist](balanced-coupling-802-specialist.md) | project adoption | `modularity:review` v1.5.0 with `balanced-coupling` |
| [Control](balanced-coupling-802-control.md)       | KB default       | `pair-capability-assess-coupling`     |

Both bindings passed the shipped `select` and `validate` checks. Each session invoked its selected skill once in diff scope. Pair’s `render` command validated the verdict and findings and produced the Architecture (Coupling) section in each record. The reports preserve both provider judgments and their pinned evidence.

The first specialist attempt stopped at the harness permission check and produced no assessment. It used no fallback. The paired runs explicitly allowed the named skills and anchored each run to its own project root. Their report-file writes were denied by the read-only harness, so the review text was retained from the session output and checked against Pair’s review template.

## Classification and merge policy

| Review                                     | Coupling judgment | Coupling dimension | Overall risk | Authoritative gate | Merge recommendation |
| ------------------------------------------ | ----------------- | ------------------ | ------------ | ------------------ | -------------------- |
| [Specialist](balanced-coupling-802-specialist.md) | Tolerable         | Green → yellow     | Red → red    | Fail               | Changes requested    |
| [Control](balanced-coupling-802-control.md)       | Tolerable         | Green → yellow     | Red → red    | Fail               | Changes requested    |

Both providers identified the same seam. The shared resolver compares the v1 declarations’ shape descriptions for exact equality. The specialist described this as brittle contract coupling. The control described it as model coupling because independently released providers must repeat exact wording. Both found that the wording stayed stable on this diff and assessed the imbalance as tolerable. [Contract definition and validator at the reviewed head](https://github.com/foomakers/pair/blob/d0eb5d3912e2083c2f9b20b3158a7b48c1573c01/packages/knowledge-hub/dataset/.pair/knowledge/assets/capability-provider.mjs#L561-L604)

The #801 refinement matrix started coupling at green. With classification enabled, the unbalanced, stable verdict raised that dimension to yellow in both runs. Core business impact already set overall risk to red. The CI snapshot had two failed smoke jobs and a pending build. Review used the unprotected-branch fallback and requested changes in both runs. The local state helper returned `not-approved` and denied merge for the captured signals. [Quality model](../../.pair/knowledge/guidelines/quality-assurance/quality-model.md) · [Ubuntu smoke](https://github.com/foomakers/pair/actions/runs/48011042539/job/147288790387) · [macOS smoke](https://github.com/foomakers/pair/actions/runs/48011042539/job/147288790341)

Separate contract evidence covers the branches absent from PR #815. In `coupling-project-raises`, the critical finding raises green to red and reaches a changes-requested verdict with passing gates. In `coupling-favorable-verdict-red-gate`, the balanced verdict preserves the yellow floor and the failed mandatory check still prevents approval. The #800 delivery record reports that all changed-skill cases passed. The local state helper also returned `to-be-reviewed` for `fail approved red 1` and denied merge even with explicit approval. [Critical case](https://github.com/foomakers/pair/blob/fc5fce5453819c7f488bcd9f5fda20e84dcbea03/packages/knowledge-hub/dataset/.skills/process/review/review.eval.yaml#L139-L210) · [Favorable case](https://github.com/foomakers/pair/blob/fc5fce5453819c7f488bcd9f5fda20e84dcbea03/packages/knowledge-hub/dataset/.skills/process/review/review.eval.yaml#L394-L457) · [#800 verification](https://github.com/foomakers/pair/pull/814#testing)
