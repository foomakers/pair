# Team in Fleet (epic #829)

Status: **design approved for now by the maintainer (2026-12-31)**; open questions below. Static mockup with illustrative data, built on the approved prototypes [`../903-fleet-project`](../903-fleet-project) and [`../935-factory`](../935-factory) (same stylesheet, header and tokens; UI text in English). Not a screenshot of a released product.

Open `index.html` and switch view with the URL hash (`?dark` or the header button for dark).

| Hash | Screenshot | Card | View |
| --- | --- | --- | --- |
| `#run` | `screenshots/run.png` | #975 | Run: member, role and account per step, handoff, step waiting with reason |
| `#card` | `screenshots/card-drawer.png` | #975 (data from #966) | Board card drawer: sponsor and delegated bot |
| `#overview` | `screenshots/overview.png` | #975 | Overview rows: sponsor, delegate, working now, attention list |
| `#team` | `screenshots/team-channel.png`, `team-channel-dark.png` | #976 | New Team destination: thread per card, pair-only conversation, turn cap, handed to a person |
| `#members` | `screenshots/team-members.png` | #977 | Members and roles read-only, suspended bot, suspend/resume, audit |
| `#handoff` | `screenshots/handoff.png` | #978 | Hand a step or card over, command outcomes |
| `#pair` | `screenshots/pair.png` | #983 | Pair on two machines: writer, shared commit, swap |

`#board` is the Board behind the drawer. Each view is an independent snapshot; data may differ slightly in time.

## Decisions shown

- A member is a person or a bot; role (per step) and account are separate facts.
- Bot vs person without colour: square dashed avatar with bot glyph, round avatar with initials, and a written Bot/Person tag.
- Choice: first eligible in declared order; nobody eligible means the step waits and lists each member's cause. Contributors do not review.
- GitHub assignee is the sponsor; the bot is the delegate (`delegate:<member>`).
- Channel: thread per card, group limit enforced on writing only, turn cap, then the card owner decides. A message never grants permission.
- Roles and teams come from repository files and are not edited in Fleet. Suspend stops the next step of that bot only.
- Handoff goes through the signed command queue with the same rules as the CLI; nothing is reassigned automatically.
- Pair: one writer; swap is commit and push, update from that commit, then change writer.
- Team sits between Factory and Machines; Chat and Commands stay run tabs.

The Workflow tab link opens the pair view and the Chat tab link opens the channel; this is mockup navigation only.

## Questions for the maintainer

1. Approve Team as a seventh destination (903 IA lists five, #935 added Factory)? Alternative: Members under Settings.
2. Which grant writes messages, suspends/resumes and hands over? Mockup assumes Control; no new grants.
3. Is suspend hub state (mockup) or a change to the team file? Does it apply per repository? Does the running step finish (mockup: only new steps do not start)?
4. Which member does a person in Fleet write as: the GitHub login matched to `login` in the team file? Can non-members write?
5. Run Chat tab (#898) and the card thread: same content filtered by run, or separate?
6. Channel retention.
7. Pair: writer machine offline: wait (mockup) or allow a manual swap from the last pushed commit? Is "Swap writer" a UI action at all (no story owns it)?
8. "Hand card over" from the drawer: same form as from the run?
