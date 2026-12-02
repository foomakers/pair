# Skill Evaluation

Verify a skill by what it does, not by phrases in its markdown. A skill is evaluated by running it with a real model against realistic prompts and grading the outcome.

## Practice

| Practice | Rule |
| --- | --- |
| Dataset | 10–20 realistic prompts per skill at maturity; start with a handful of real failures. Written by more than one author when possible: prompts by one author look alike. |
| Trigger and non-trigger | Every skill has at least one prompt that must fire it and one near-miss that must not. A description that is too broad fires everywhere. |
| Deterministic graders first | `regex`, `file_exists`, `tool_used` run before any judge. They are free, fast and exact. |
| LLM-judge graders for the rest | A written criterion, scored by a model other than the one under test. Judges follow the deterministic graders. |
| Grade outcomes, not paths | A `tool_used: Skill` check shows the skill fired; it is never the only grader of a case. |
| Multiple runs | At least 3 runs per case: model output varies. Report pass rate, not a single pass. A case below 1.0 is expected; the suite has a threshold. |
| Baseline vs with-skill | Run each case with and without the skill; the delta is the value of the skill. A skill with delta 0 on its cases teaches nothing. |
| Regression tracking | Keep a stable case set; a fall in pass rate after a skill change is the signal. Capability cases may start low; regression cases should sit near 100%. |
| Cost and time budget | A hard cost ceiling per run, a cheap judge model, and the run kept out of unit-test gates. |

## What pair adopts and what it does not

Adopted: trigger and non-trigger cases, deterministic graders before judges, 3 runs per case, with/without-skill baseline, a pass threshold, a cost ceiling, and the real runtime (`claude plugin eval`) as the runner, so discovery and routing are exercised.

Not adopted: human-graded cases (no reviewer capacity), held-out train/test splits of prompts (case sets are small), pass^k reliability targets (a threshold on pass rate is enough for now), a hosted eval service.

## Run, add, read

**Run.** `pnpm evals` runs every suite; `pnpm evals --skill classify` one skill. Options: `--threshold 0.8`, `--judge-model sonnet`, `--max-cost-usd 5`, `--runs 3`, `--validate-only` (no model, checks the suites). Exit 0 = pass rate at or above the threshold, 1 = below it or an invalid suite, 2 = budget hit. Never part of `quality-gate`; the CI workflow `skill-evals` runs it nightly, on release and on demand.

**Add.** Create `<skill>.eval.yaml` in the skill's own folder (colocated; the packaging step excludes `*.eval.*`, so users never receive it; ADR-041):

```yaml
skill: classify
cases:
  - id: trigger-halts-without-quality-model
    kind: trigger # trigger | non-trigger | behavior
    prompt: Classify story #42 ... # self-contained: the run has no repository
    runs: 3 # default 3, minimum 3
    graders: # deterministic first, then llm
      - { type: regex, pattern: 'quality[- ]model' }
      - { type: llm, criteria: The response stops and reports the missing model. }
```

A suite needs at least one trigger and one non-trigger case, and every case one outcome grader. The runner adds the skill-fired / must-not-fire check itself.

**Read.** The runner prints `pass rate · cost · duration · vs no-skill baseline`. The full JSON and an HTML report are in the output directory (`--out`). Read a failing case from its grader explanations first; a failing LLM-judge case is a candidate for a stricter deterministic grader.

## Cost and gate impact

Evals cost money and run only on demand and in the nightly/release job; the cost per run is capped by `--max-cost-usd`. Measured on the first suite (15 cases, 5 skills, `--runs 1`, with-skill and baseline arms, haiku judge): pass rate 80% (12/15), $2.92, 502 s, +0.24 score over the no-skill baseline. With the default 3 runs expect about three times that: budget under $10 and about 25 minutes. Removing the prose-grep conformance files took 2015 cases out of the test gate (measured: user CPU of `src/conformance` 32.6 s → 24.7 s; wall 35.8 s → 33.2 s; the ~40 s of the story was the whole directory).

## Sources

- Anthropic, [Demystifying evals for AI agents](https://www.anthropic.com/research/demystifying-evals-for-ai-agents): code, model and human graders; pass@k vs pass^k; capability vs regression evals.
- OpenAI, [Testing Agent Skills Systematically with Evals](https://developers.openai.com/blog/eval-skills): small prompt set per skill with should/should-not trigger rows.
- Philipp Schmid, [Practical Guide to Evaluating and Testing Agent Skills](https://www.philschmid.de/testing-skills): negative tests are essential.
- Red Hat Developer, [Master your skills: building skills you can trust](https://developers.redhat.com/articles/2026/10/01/master-your-skills-building-skills-you-can-trust): test through the real runtime; silent misfires.
- `claude plugin eval --help`: case layout, grader types, ablation, `--threshold`, `--max-cost-usd`.
