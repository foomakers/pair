# Discovery workflow

Run `pair-cli run discovery --card 641`, where the card is the root to explore. The root must be an initiative or epic: brainstorm refuses any other root before the interview (`failed`), because the host confirms `cards` as descendants of the root.

The shipped workflow has two steps:

```yaml
steps:
  brainstorm:
    kind: brainstorm
  refine:
    kind: generic
    uses: refinement
    each: cards
```

`brainstorm` is interactive, so a headless run parks and prints the session resume instruction. Resume it in an agent session: the interview runs in the conversation. When it ends `ok`, the host checks that every id in `cards` exists and descends from the root, else the step fails `result-not-confirmed`.

`each: cards` runs the [refinement workflow](workflow-refinement.md) once per produced Draft story. Each story has its own run and worktree, scheduled with `--parallel` and prerequisites. A failed or parked card does not stop the others. Epics and cards that are not Draft are `not-applicable`. With no cards the `refine` step is `skipped` and the run is `done`. The run prints each card's outcome. Repeat the command to resume; completed cards are skipped.
