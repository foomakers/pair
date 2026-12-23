# Fleet — information architecture

Status: the prototype direction was accepted; detailed behavior and implementation remain to be refined.

## Goal

Quickly answer three questions: what needs my attention, what the fleet is working on, and how work in a repository is progressing. Move from each answer to its details and relevant actions without losing context.

## Model and scope

- **Repository**: a selectable work context. Each repository has one **Board**; its tracker and code host may differ.
- **Card**: work in a tracker; it can have a parent, children, pull requests, and zero or more runs.
- **Run**: a workflow execution for one or more cards, with steps, optional rounds, logs, and a machine.
- **Machine**: a physical or virtual runner that can execute runs for multiple repositories.
- **Pull request**: belongs to a code host and can be linked to one or more cards; its state is independent of the card state.

The header selector always identifies the scope: **All repositories** or a specific repository. The global scope includes only authorized data; the Board requires a repository. Machines are shared, but run details respect the selected scope. Navigation and back actions preserve repository, filters, and origin.

## Proposed navigation

```text
Scope: all repositories / a specific repository

Overview      What needs attention and what is happening
Board         Cards and PRs for the selected repository
Runs          Executions, groups, and workflow status
Machines      Runners, availability, and linked runs
Settings      Connections, access, and permissions
```

Navigation names stable objects and goals. Workflows and steps belong to a run; approvals and questions are activities in that run; commands and chat are its history and actions. They are not separate top-level sections. Global search finds repositories, cards, runs, and machines within the authorized scope.

## Destinations and content

### Overview

Place **Needs your attention** first, with the reason, repository, card, machine, and a link to the relevant context. Follow with active runs, unavailable machines, and an activity summary. Global totals include only visible repositories; selecting a repository narrows them. Do not expose unauthorized actions.

### Board

Provide one board per repository, with columns based on tracker states. The proposed hierarchy uses expandable parent rows; child cards stay in their own state columns. Cards without a hierarchy remain visible independently; if the provider does not expose hierarchy, show a flat board. Search and filters for assignee, labels, and Fleet activity use the data available. If a filter hides a parent needed to understand a result, keep it as context and indicate that it is outside the filter.

A card shows its title, identifier, and compact run and PR indicators. Its detail shows state, hierarchy, tracker link, linked PRs, and runs with their machines and states. Opening a run enters its detail; returning preserves the Board. Card actions depend on tracker capabilities and permissions; otherwise offer a source link.

### Runs

Provide one list, filterable by state, repository, workflow, and machine, with optional grouping by machine, repository, workflow, or state. Aggregates respect filters and selection: calculate progress from units, not an average of percentages; report unknown tokens separately. Run detail combines summary and history, workflow tree, steps and rounds, evidence, and chat. Step detail provides outcome, duration, tokens, handoff, and available logs. Fan-out children retain a link to their parent.

Highlight questions and approvals in the relevant run; show PR context and the commit to approve before an action. History shows the actual outcome of messages and commands: queued, delivered, completed, rejected, or expired, as applicable. A received command does not imply a completed effect.

### Machines

List machines with presence, version, capabilities, last contact, and visible runs. Machine detail links to authorized runs; an offline machine retains its last known state with time and source. Mark unsupported protocols and exclude them from aggregates they cannot supply. This view is read-only in the first increment.

### Settings

Provide tracker and code-host connections, hub information, and per-repository permissions for authorized users. Hosted login and expired sessions are access flows, not operational destinations; localhost follows local mode. Keep `view`, `transcript`, `control`, `launch`, and `approve` grants distinct. Do not display repositories without a grant.

## Main journeys

1. **Act**: Overview → waiting item → run → question or approval → submit → actual outcome. If state changes, show the current state and rejection rather than a false success.
2. **Work → execution**: select repository → Board → card → run → workflow → step → evidence. Breadcrumbs and back navigation preserve origin.
3. **Execution → work**: Overview or Runs → run → card and PR → tracker or code host. Sources may differ.
4. **Investigate the fleet**: Runs → group by machine → machine → run; or Machines → machine → run. Aggregates do not duplicate runs.
5. **Change scope**: select another repository → remain in the destination when applicable, with data and filters valid for the new scope. Moving from “all” to Board requires a repository.

## Cross-cutting states

- **Empty**: distinguish a repository without cards, no filter results, no runners, and no runs; offer the relevant next step.
- **Partial or stale data**: show last update and source; never present cached data as current. Distinguish measured, estimated, and unknown tokens; never invent missing durations.
- **Provider or hub unavailable**: explain what is missing, retain the last valid data with its age, and offer a way back or retry when possible.
- **Permissions**: hide unauthorized actions according to the applicable story; distinguish unsupported provider capabilities from unavailable data. Do not expose unauthorized repositories.
- **Keyboard and accessibility**: provide complete keyboard navigation, visible focus, semantic structure, labels and states conveyed without relying on color, and announced expandable hierarchy.

## Story map

| Scope | Stories | Destination |
| --- | --- | --- |
| Shell, overview, machines, empty and error states | #887 | Overview, Machines, cross-cutting states |
| Runs, workflows, steps, and rounds | #888 | Runs → detail |
| Groups and aggregates | #889 | Runs → grouping |
| Login and grants | #892, #893 | Access and Settings |
| Commands, questions, approvals, chat, offline | #894–#899 | Runs → detail / history; waiting items in Overview |
| Board, cards, PRs, and links | #903 | Board ↔ run detail |
| Brand kit | #881 | All destinations |

## Astra review

Astra confirmed the separation between the global Fleet view, selected repository, and administration. The hierarchy must support multiple epics, standalone cards, and parents in different states, counting each card once. An alternative is to show the parent path above children within each column. The main proposal retains expandable rows from the prototype; the choice between these variants remains open.

Do not assume a card maps to one repository: a tracker can serve several repositories and a card may not expose one. Define an explicit association rule or show an “association to be defined” state; never invent an assignment.

## Increments and open points

- **First increment**: navigation, overview, runs, groups, machines, and states in read-only mode; Board capabilities and sources require refinement. Do not promise unavailable access or actions.
- **Later increments**: hosted login, grants, commands, answers, reviews, and chat per #892–#899. Show an action only when supported and authorized.
- **To refine**: the “all repositories” scope; hierarchy rows versus per-column parent context; waiting items in Overview and run detail; Board scope in the first increment; actual links, hierarchy, and actions supported by each provider.

## Proposed UX validation

Using representative data, ask participants without instructions to find and resolve a waiting item, navigate from a card to its run and PR, find an offline runner, and switch repositories without confusing the data. Observe path, detours, time, and understanding of scope; include keyboard, missing-data, and restricted-permission cases. Check hierarchy with parents in different states and with a tracker that does not expose hierarchy.

## Design decisions and references

These choices guide the prototype; the affected stories still need alignment and refinement.

### Requested or accepted choices

- A repository selector and one **Board** per repository. Global scope is separate from repository scope.
- Board grouped by state, with card hierarchy when available and a flat view otherwise. The exact hierarchy treatment remains to be refined.
- Proposed architecture: Overview, Board, Runs, Machines, and Settings; workflows and steps live in the run.
- Accepted composite direction: Linear's clarity and density, operational references from Vercel and Langfuse, and the visual and waiting-state references below.
- pair identity: [brand guide](../../../packages/brand/BRAND.md), logo, Plus Jakarta Sans, blue/teal, and the Alignment, Precision, and Flow pillars. The proposed control extension is in [brand-dashboard-proposal.css](brand-dashboard-proposal.css), not yet in the production package.

### References considered

| Reference | Proposed application | Limitation |
| --- | --- | --- |
| [Linear — UI refresh](https://linear.app/changelog/2026-03-12-ui-refresh) and [board](https://linear.app/docs/board-layout) | Consistent navigation, visual hierarchy, density, and filters. | pair must express its own brand. |
| [GitHub Projects — hierarchy](https://github.blog/changelog/2026-03-05-hierarchy-view-improvements-and-file-uploads-in-issue-forms/) | Parent/child relationships and avoiding duplicate board items. | Capabilities and hierarchy vary by tracker. |
| [Vercel Observability](https://vercel.com/docs/observability) | Moving from operational overview to logs and details. | Adapt to agent runs. |
| [Langfuse — walkthrough](https://www.youtube.com/watch?v=THfB4p2xCFY) | Exploring runs, steps, evidence, and costs. | Keep the overview focused. |
| [Resq.io — Behance](https://www.behance.net/gallery/244219529/Resqio-AI-Powered-Management-Platform) | Operational hierarchy and overview atmosphere. | Visual concept, not usability evidence. |
| [AI Workflow Dashboard — Dribbble](https://dribbble.com/shots/27350301-AI-Workflow-Dashboard-UI-UX-SaaS-Platform) | Recent activity and human intervention queue. | Visual concept. |
| [AgentFlow AI — Dribbble](https://dribbble.com/shots/27957512-AgentFlow-AI-AI-Workflow-Automation-Dashboard) | Approval context and moving from waiting to decision. | Concept with illustrative data. |
| [Nexora Studio — Behance](https://www.behance.net/gallery/253989239/Nexora-Studio-Workflow-Automation-Dashboard) | Workflow list and connections. | Visual concept. |
| [Error & Risk Alerts — Dribbble](https://dribbble.com/shots/27030743-AI-Automation-Dashboard-Error-Risk-Alerts) | Contextual detail for failed steps and errors. | Visual concept. |
| [Base UI](https://base-ui.com/) and [shadcn/ui](https://ui.shadcn.com/) | Control behavior and presentation references to adapt to pair tokens. | No dependency adopted; compatibility and accessibility remain to be verified. |

### Applying brand pillars to controls

- **Alignment**: make selected context and action outcomes explicit.
- **Precision**: make labels, state, and provenance recognizable without relying on color alone.
- **Flow**: predictable controls, keyboard access, visible focus, and preserved navigation context.

Prototype selectors have a brand-aligned trigger and retain the native menu; final behavior and any adoption of dedicated primitives remain for refinement.
