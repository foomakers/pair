# Team in Fleet (epic #829)

Status: **design approved by the maintainer (2026-12-31)**. Static mockup with illustrative data, built on the approved prototypes [`../903-fleet-project`](../903-fleet-project) and [`../935-factory`](../935-factory) (same stylesheet, header and tokens; UI text in English). Not a screenshot of a released product.

Open `index.html` and switch view with the URL hash (`?dark` or the header button for dark).

| Hash | Screenshot | Card | View |
| --- | --- | --- | --- |
| `#run` | `screenshots/run.png` | #975, #977, #978, #992 | Run #412: member, engine and model, role and account per step, delivered handoff, step waiting with each member's cause |
| `#overview` | `screenshots/overview.png`, `overview-accepted.png` (`#overview-accepted`) | #975, #976, #992 | Attention list with accept, decline and deliver for the receiver; runs with sponsor, delegate and who is working now |
| `#received` | `screenshots/received.png` | #992 (rules of #969), #975 | Run #421 seen by robin: received step, accept or decline |
| `#received-decline` | `screenshots/received-decline.png` | #992 | Decline with a reason; `received-declined.png` after it |
| `#received-accepted` | `screenshots/received-accepted.png` | #992 | Deliver; `received-delivered.png` after it |
| `#board` | `screenshots/board.png` | #975 (data from #966) | Cards with sponsor and delegated bot |
| `#card` | `screenshots/card-drawer.png` | #975, #976, #978 (data from #966) | Drawer of #418: sponsor, delegate, run, thread, hand over; `#card-412` for a card held by a person |
| `#team` | `screenshots/team-channel.png`, `team-channel-dark.png` | #976 (read), #991 (write) | New Team destination: thread per card, people and bots, conversation limited to a pair and its sponsor, turn cap, person asked |
| `#members` | `screenshots/team-members.png` | #977 | Members with engine and model, roles, read-only; suspended bot; audit |
| `#members-nova` | `screenshots/suspend.png` | #977 | Suspend with a reason; `#members-ivo` for resume |
| `#handoff` | `screenshots/handoff.png` | #978 | Hand over form, command outcomes |
| `#handoff-queued` | `screenshots/handoff-queued.png` | #978 | The same page after Send |
| `#pair` | `screenshots/pair.png` | #983 (check), #993 (swap) (depends on #968, #976, #991, #913, #935) | Pair on two machines: writer, shared commit, swap at step 2 of 3 |

#975 only shows members. Assigning from the UI is outside its scope: handing over belongs to #978.

All views show one moment, today 11:04. The signed-in person is noor in the channel, robin in the hand over form, in Overview and in `#received`.

## What the mockup shows

- A member is a person or a bot. Member, role, account, engine and model are separate facts, recorded per step.
- Bot and person differ without colour: dashed square with a bot glyph, round avatar with initials, and a written Bot or Person tag.
- First eligible member in declared order. Nobody eligible: the run is parked, each member's cause is listed, and someone resumes it (ADR-043).
- The GitHub assignee is the bot's sponsor and the bot is the delegate (`delegate:<member>`). A pair owns its card together: one label per bot, and the first bot's sponsor is the assignee. A person who accepts a handoff becomes the assignee and the labels go.
- Channel: one thread per card, a group that limits who writes and not who reads, a turn cap. At the cap Pair asks a person: first the bots, then the card owner, then the bot's sponsor.
- Pair turns (`pairing.turns`) and bot messages (`channel.turns`) are two counters.
- Roles and teams come from the repository files and are not edited in Fleet. Suspend is for bots only; the running step finishes.
- Handoff: one per card, for the step due, with the rules of the CLI. Accept and deliver are separate from the outcome of the command (queued, completed, rejected, expired). Only the command expires, not the step given to a person.
- Pair: one writer. Swap is commit and push to the card branch, update from that commit, change writer.
- Fixed limits on screen: approval only from a person (`#run`), no review of one's own code (`#run`, `#pair`), one writer (`#pair`), a message grants nothing (`#team`).

## Not drawn

Only the additions are drawn. These approved parts of 903 stay as they are: the Runs list and the run's Workflow side panel; GitHub link, parent and pull request in the drawer; token trend and machines in Overview; search, filters and hierarchy on the Board.

Rows without an arrow have no view here, such as the threads of the other cards. `Hand card over` is drawn for #412 (opens the form) and #418 (not possible while a step runs). Run #421 has no other views. `Send` and `Resume run` do nothing, and the suspend dialog only closes. Factory, Machines, Settings, search and the other run tabs open the approved prototypes.

## Changes since the approved version

- **Run**: sixth step, Approval; Resume; the run no longer resumes by itself.
- **Cards**: #412 belongs to robin after the handoff; #421 waits for robin instead of running; #418 names both bots of the pair; the drawer shows #418.
- **Channel**: noor is in the group and writes; at the cap the sponsor is asked, no longer "the owner"; refused attempts are not shown.
- **Members**: real step kinds and access per role; suspend asks for a reason; offline machine shown.
- **Hand over**: no choice between step and card; blockers; new owner stated; approved outcome names with sender and expiry.
- **Pair**: no `Swap writer` button; code travels through Git, not through the hub.
- **Received step**: accept, decline with a reason and deliver, in run #421 and in the Overview attention row.
- **Engine and model**: in Team members and in the steps table of a run.
- **All views**: rows stack on narrow screens, focus follows navigation, no link leads to another card.

## Decisions (maintainer, 2026-12-31)

- Team is a top-level destination.
- The existing `control` grant covers writing in the channel, suspending a bot and handing over. No new grant.
- Suspension is kept on the hub; an offline machine applies it when it reconnects, and the UI says so.
- Only team members write in the channel, matched by GitHub login.
- The run Chat tab (#898, instructions to the agent) and the card thread (team conversation) stay separate.
- Channel messages are kept 30 days by default, configurable.
- Pair across machines: if the writer's machine goes offline the pair waits; no manual swap for now.
- Accept, decline and deliver a step are also available in Fleet (#992), with the rules of #969.
- A handoff may ask again a member who declined, with a warning.
- The thread does not show refused messages.
- Engine and model of each member are shown in Team (#977) and in the steps of a run (#975).

## Regenerate a screenshot

```bash
pnpm --filter website exec playwright screenshot --viewport-size=1440,900 --full-page --wait-for-timeout=1200 "file://$PWD/docs/design/829-team/index.html#run" "$PWD/docs/design/829-team/screenshots/run.png"
```

Dark: `index.html?dark#team`. Without `--full-page` for `#card` and `#members-nova`, which open a dialog.
