---
name: stdd-finish-change
description: Details of the closing review, PR evidence, required checks, and runtime verification
when: An implemented change is verified locally and ready for review, delivery, or handoff.
---

# Finish change

1. Run the complete affected verification through `stdd verify -- <command>`.
<!-- cap:subagents|crossCli -->
2. Get one independent review of the finished diff. An implementation-only
   change needs none unless it has a plan, a delegated slice, or an earlier
   verdict, or its risk calls for one.
<!-- /cap -->
<!-- cap:crossCli -->
   `stdd review --via {{STDD_CROSS_CLI_REVIEW_VIA}}` runs the other CLI
   read-only and records the verdict.
<!-- /cap -->
<!-- cap:subagents -->
   `stdd review --via subagent` prints the path of a brief. Give it to a fresh
   read-only subagent, never with this session's history, and record its JSON
   with `stdd review --result <file>`. When it asks for two reviewers, start
   both at once and pass both results in one call.
<!-- /cap -->
3. If the delivery is a PR, draft its evidence line with `stdd evidence`,
   open or update the PR, and run `stdd ci --watch`.
4. Verify a deploy, migration, publish, or other runtime effect on its own
   surface. Green CI does not prove it.
5. Run `stdd task finish` once everything the user asked to deliver is done.
   A change asked for as a local edit needs no PR.

<!-- cap:subagents|crossCli -->
## After the verdict

- Do not edit between a dispatch and its verdict: the verdict would be stale
  and the round lost.
- `changes-requested`: fix the findings and repeat the command. The next
  review looks at the fixes and what they touched. Prove a test the reviewer
  doubts with `stdd red --without-impl`. A finding leaves without a fix only
  when the user cuts its work from the scope; record that with `stdd defer`.
- `approved`: the checkout is frozen, except for a small edit such as an
  advisory fix. Run `stdd verify`, then `stdd review --settle`. The command
  refuses an edit that is too large or touches a risk path; that one needs
  `stdd review`.
- Past the review budget, `--force --reason <text>` buys one more round. Say
  what it should settle.
<!-- /cap -->

## Required checks

`stdd ci --watch` follows the PR's current head and exits 0 only when the
complete set of checks is green. Do not write your own poller. On GitLab the
nearest equivalent is `glab ci status --live`.

| You see | Do |
| --- | --- |
| Green seconds after a push, with few checks | Wait: the full set has not registered yet |
| A failure on an older commit, or `cancelled` on a superseded run | Nothing: it is not about the current head |
| A failure on the current head | Read the failed job's log, reproduce it locally, fix the cause, push, watch again |
| The watch timed out | Read the run page, then re-run or escalate. Never report green |

The review result contract, the budget, the settlement conditions, and the
`stdd evidence` and `stdd check-pr` flags are in
`method/reference-commands.md`; open it when one of them blocks a step.

Merge, deploy, publish, or change an external system only when the user asked
for it or `stdd policy show` lists it as permitted. Verify the condition of
that permission first and say what you verified.
