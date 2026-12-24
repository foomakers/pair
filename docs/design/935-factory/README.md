# Factory view and step eligibility

Status: **design approved by the maintainer (2026-12-24)**. Static mockup with illustrative data, built on the approved Fleet prototype in [`../903-fleet-project`](../903-fleet-project) (same stylesheet and tokens; UI text in English). Not a screenshot of a released product.

Open `index.html` and switch view with the URL hash.

| Hash | Screenshot | Card | View |
| --- | --- | --- | --- |
| `#factory` | `screenshots/factory.png` | #935 | Factory: lines, workflow, start rule, last and next start, assigned fleet |
| `#assign` | `screenshots/assign.png` | #935 | Line `night`: fleet per line and per step, unsaved change, audit trail |
| `#eligibility` | `screenshots/eligibility-ineligible.png` | #936 | Run activity with an `ineligible` outcome |
| `#eligibility-unknown` | `screenshots/eligibility-unknown.png` | #936 | Run activity with an `unknown` outcome |
| `#eligibility-workflow` | `screenshots/eligibility-workflow.png` | #936 | Workflow tab: outcome per step boundary |

## What the mockup shows

- A fleet is a named group of machines; a line without a fleet starts on any online machine.
- Assignment is per line, with an optional override per step.
- An offline fleet makes the step wait; nothing is reassigned automatically.
- Changing an assignment needs the `launch` grant and is recorded with author and time.
- Factory is a top-level destination between Runs and Machines.
- Eligibility is shown in the run metrics, as a notice in Activity, and between steps in the workflow; `ineligible` uses the warning color because the run is not stopped, `unknown` stays neutral.

The cards hold the decisions: #935 (factory view, assignment) and #936 (step eligibility in the run view).

Regenerate a screenshot:

```bash
pnpm --filter website exec playwright screenshot --viewport-size=1440,900 --full-page --wait-for-timeout=1200 "file://$PWD/docs/design/935-factory/index.html#factory" docs/design/935-factory/screenshots/factory.png
```
