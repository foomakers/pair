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

Use two isolated local Pair trees at the pinned base and one read-only source tree at the pinned head. Export the installed plugin with `git -C "$pilot_dir" archive HEAD` into an ignored directory. Keep the upstream files byte-identical. Beside its `skills/review/SKILL.md`, add a local `capability-provider.json` using Pair’s built-in declaration as the starting point. Set only `entryPoint` to `modularity:review`. The declaration supplies the v1 slot / output contract for the pilot’s mapping. Load that same plugin directory in both sessions.

In the specialist tree, write `.pair/adoption/tech/capability-bindings.json` with this content. In the control tree, omit the file. Omit the invocation override in both.

```json
{
  "bindings": {
    "review.assess-coupling": { "entryPoint": "modularity:review" }
  }
}
```

Run `/pair-process-review $pr=815 $story=801 $dispatched=true $classify=true` in Claude Code v2.1.337 with model `claude-sonnet-5-5` and medium effort. Supply the saved PR inputs to both sessions and retain the results locally. The pilot evaluates classification and merge policy against the captured CI snapshot. It uses no write access to the target PR.

For the upstream scope interview, use the changed review caller, resolver and provider integrations. Pair ships the caller and resolver together and maintains them in one team. External providers can have separate owners and release schedules. Collaborative Workflow is core and Knowledge & Standards is supporting. The domain catalog leaves volatility unrated, so each review must ground its volatility judgment in the integration and its evolution.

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
