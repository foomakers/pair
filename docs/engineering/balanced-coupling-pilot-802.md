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
