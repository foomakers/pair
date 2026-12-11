# DDR: Attribute changes to the responsibility they change

## Status

Accepted for [#510](https://github.com/foomakers/pair/issues/510).

## Date

2026-12-11

## Context

The [six-subdomain inventory](https://github.com/foomakers/pair/issues/510) found one missing context assignment and three sources of ambiguous attribution. The CLI both coordinates work and connects external tools. The dataset carries guidelines, workflows and the machinery that ships them. A session can generate a document whose content another subdomain owns.

Change history makes these boundaries observable. The provider selection in [PR #817](https://github.com/foomakers/pair/pull/817) changed dispatch semantics across the interpreter, CLI and skill. The decision-log edits in [PR #821](https://github.com/foomakers/pair/pull/821) changed durable policy records independently of dispatch. The Oxlint migration in [PR #751](https://github.com/foomakers/pair/pull/751) changed shared configurations consumed by many packages. The site in [PR #381](https://github.com/foomakers/pair/pull/381) began deriving catalog data from its producer.

## Decision

Retain the three contexts and six subdomains. Use the changed responsibility as the unit of attribution. The [context map](../product/context-map.md#subdomain-index) assigns each registered subdomain to its owning context.

| When a change affects | Subdomain responsible |
| --- | --- |
| Steps, coordinator, dispatch decisions, engine selection and run history | Collaborative Workflow |
| How an implementation session turns validated inputs into code or documentation and revises its output | Code & Documentation Generation |
| Guideline content, project adoptions, model definitions and durable ADR/ADL/DDR records | Adoption & Guidelines |
| The instructions or examples a practitioner follows, including harness guides | How-To Knowledge |
| Host adapters and harness provisioning, release transforms, cache identity, docs routing/rendering and gate execution | Integration & Process Standardization |
| Shared lint, format, compiler and visual standards, their configuration and brand assets | Development Tooling Standards |

A change to the authoring or generation mechanism belongs to its producer. A change to the policy expressed in the output belongs to the policy owner. Installation and rendering can change independently of either. A review of a mixed diff attributes each of those changes separately. A context borrowing vocabulary marks the term as consumed and names its owner.

## Alternatives and consequences

A redesign around CLI, dataset and website would give each deployable a short ownership label. It would split one stage-selection change across contexts and assign the very same guideline a second owner when rendered. A separate tooling context would also introduce another boundary for low-volatility settings maintained by the same team as the standards. The revision gives shared tooling a home in Knowledge & Standards. The trade-off is that reviewers must read what changed inside a shared package.

The distribution decision of [July 19](2026-07-19-merge-kb-management-into-integration.md) continues to own packaging. This decision supersedes its description of Generation as an author of KB knowledge. It supersedes the unmapped classification in clause 2 of the [July 25 decision](2026-07-25-ul-borrowed-terms-and-docs-site-dissemination-ownership.md). The site’s pipeline, routing and staleness gate belong to Integration & Process Standardization (Supporting). The borrowed-term and content derivation rules still apply. Existing context names and links carry forward.

## Vocabulary migration

The former workflow entity “Decision log” resolves to [Run history](../product/subdomain/collaborative-workflow.context.md#entities) for step outcomes and [Decision record](../product/context-map.md#entities) for durable project decisions. “Workflow profile” and “Model class” describe the earlier delivery cycle. Current runs select a configuration and a concrete model under [ADR-034](../tech/adr/adr-034-workflow-configuration-files.md). For “Cycle hook” and `failed-hook`, see the [original executor decision](2026-09-29-cycle-hooks-one-executor-two-coordinators.md) and its [step-based successor](../tech/adr/adr-036-no-hidden-rules-approvals-and-gates-are-steps.md).

## Context Map Impact

The map indexes the owner beside the classification. The context files own their terminology and coverage. The scoped workflow glossary distinguishes run history from accepted project decisions. Release and gate tooling retain their package mapping under [ADR-014](../tech/adr/adr-014-tool-package-boundary-by-bounded-context.md). Scoped mapping still follows [ADR-012](../tech/adr/adr-012-map-subdomains-contexts-process-to-capability.md).
