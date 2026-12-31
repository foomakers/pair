# Factory YAML

A factory describes named lines in one repository. Save the definition as
`.pair/adoption/tech/factories/<name>.yaml` and validate it before previewing the
cards beside the project's tracker data.

```bash
pair-cli factory validate starter
pair-cli factory validate starter --json
pair-cli factory preview starter delivery
```

Pair ships a `default` factory with two lines. `pr` runs `delivery` on Ready
cards and parks each one for approval before the merge. `batch` runs
`delivery-auto` on Ready cards labelled `batch`, three at a time. It merges
after an approved review, green checks and any
[required repository approval](https://pair.foomakers.com/docs/reference/workflow-kinds#merge)
on the current PR head. A project file `.pair/adoption/tech/factories/default.yaml`
replaces the whole shipped file. Validation prints the source of each line,
`project` or `shipped`.

```bash
pair-cli factory validate default
pair-cli factory run pr --dry-run
```

The [shipped starter factory](factory-examples/starter.yaml) references an
[existing workflow](workflow-grammar.md). Each line states its workflow, start
rule, selection, run limits and fleet. A line can reference an existing
[execution configuration](workflow-configuration.md). Keep retry, timeout and
rate-limit policy with the workflow and its configuration.

- Use `and`, `or` and `not` to combine criteria. A line's criteria take
  precedence over the factory's, then the line configuration's filter, then the
  workflow's.
  Factory and line exclusions both apply.
- Read the effective expression and each excluded card's reason in preview.
  Check unreadable facts before starting work. Selection orders matches before
  applying the maximum per start.
- Declare a fleet group name or string label pairs. A step override takes
  precedence over the line and factory fleets. Validation shows the effective
  fleet per step.
- Use the validation JSON response for the definition and resolved lines. It
  has `definition` and `lines` fields.

See the [Factory YAML reference](https://pair.foomakers.com/docs/reference/factory-yaml)
for every supported key and a preview example.
