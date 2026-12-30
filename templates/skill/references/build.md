# /botsman build <TASK>

Build a taken task with agents: an implementer writes the code from the plan, a reviewer checks it, and you (the orchestrator) run the loop, keep the ledger and talk to the person. You do not write product code yourself here. Your context stays small, and each agent starts fresh from files.

## Step labels

Title: `Building <TASK>`

1. Check the plan and write the brief
2. Write the code from the plan
3. Review 1 and fixes
4. Review 2 and fixes
5. Final checks and handoff

One review line for each round this task needs (the lane line of `botsman show`). When another round turns out to be necessary, add its line: `Review 3 and fixes`. After a resume, show the steps the ledger proves as finished.

## Before the loop

0. `botsman show <TASK>`, line **lane**. A task with no plan (`size: small`) is not built with a pod: follow [the short lane](work.md#the-short-lane), unless the person asks for a full build, in which case write and approve a plan first.
1. Follow [orchestration.md](orchestration.md) for checkout, permissions and dispatch. A new task needs its branch and initial draft claim through [work.md](work.md). For follow-up on an existing open PR, preserve its current state.
2. `botsman gate plan <TASK>` passes and the person approved the plan. The gate names who approved this version, and warns when the plan or the task changed since: then show the change and ask again. Iron law 2: no plan, no build.
3. `botsman brief <TASK>` writes `.botsman/work/<TASK>/brief.md`.
4. `botsman config build` and `botsman config models`: the review rounds, the fix attempts, and the model for each role.
5. `botsman ledger <TASK> --add "orchestrator · build started"`.

## Pod or inline

`botsman config build.mode` picks who implements: `pod` (the default) starts a `botsman-implementer` agent; `inline` means you implement in the main session. `/botsman build <TASK> --inline` or `--pod` overrides it for one task.

Inline is faster and cheaper when the plan is clear and the session still has room. Use the pod when the session is already long, the task is large, or several tasks are built at once.

In inline mode you are the implementer: follow every rule of [the implementer role](../../../../.claude/agents/botsman-implementer.md) yourself (test first, the plan is the scope, one commit per step, a ledger entry per step, rulings, the refactor pass, evidence from commands you ran). Record `orchestrator · inline build` in the ledger. Nothing else changes: the reviewers are still fresh agents that did not write the code, the round minimum and the caps hold, and a finding is fixed with a test, then reviewed again. If the context runs low mid-build, record the step in the ledger and hand the remaining steps to a `botsman-implementer`.

When a task has several reasonable solutions and the person wants to compare them, [regatta.md](regatta.md) replaces the implement and refactor steps below. Everything from **Review** on is the same.

## The loop

```
implement → refactor → review 1 → fixes if needed → review 2 → (fixes → re-review if needed) → done gate → handoff
```

### Implement

In pod mode, start a `botsman-implementer` using the [model selection rules](orchestration.md#model-selection). Give it the task ID, brief path, plan path, base revision and remaining steps. It works on the current branch, one commit per step, test first.

### Refactor

The same implementer runs [one cleanup pass](../../../../.claude/agents/botsman-implementer.md#refactor-before-review) after tests pass and before recording evidence. On resume, reuse a recorded pass. This adds no agent or review round.

### Check the report

| Status | Meaning | What you do |
|---|---|---|
| `DONE` | Every step done, tests pass, evidence written under each AC | Review |
| `DONE_WITH_CONCERNS` | Done, with doubts it lists | Read the concerns. Correctness or scope doubts: settle them with the person first. Notes: review |
| `NEEDS_CONTEXT` | Something it needs is missing from the brief and the files | Find it, or ask the person. Then resume the same agent with the answer |
| `BLOCKED` | It cannot go on: a decision looks wrong, the plan does not fit the code, a dependency is missing | Do not retry. Tell the person and stop |

Record each status with `botsman ledger <TASK> --add "implementer · <STATUS> · <one line>"`. Before review, include the refactor outcome and check results, even when no edits were needed. Check the ledger for rulings already recorded. Add missing ones with `botsman ledger <TASK> --ruling …` (`--architectural` where it applies).

### Review

**Run at least `botsman config build.min_reviews` sequential, independent rounds** (two by default; the lane line of `botsman show` gives the number for this task), even if the first is clean. For each round, check `git status --short` and record `git rev-parse HEAD`. The pack compares commits, so ensure the intended implementation, tests and evidence are committed. Keep unrelated user changes out of the review. Pause writes, regenerate `botsman review-pack <TASK>` and give a fresh `botsman-reviewer` the task and plan paths, revision, full diff range and `.botsman/work/<TASK>/review-pack.md`. Both rounds cover the entire change.

Use the [model selection rules](orchestration.md#model-selection) and the round count in the ledger, including after a resume.

1. **Round one** (`models.reviewer`) focuses on AC evidence, decision compliance, scope and negative cases.
2. **Round two** (`models.second_reviewer`) independently traces integration with callers, shared contracts, failure paths and regressions, including any fixes.
3. If another review is needed within the cap, use a fresh `models.reviewer` agent to check the full change and the fixes.

Each reviewer checks the spec then code quality. Those two passes count as **one** round. The reviewer returns one verdict.

- `APPROVED`, or
- `CHANGES_REQUESTED` with numbered findings, each marked `blocking` or `minor`, with file and line.

Record the round, actual model, reviewed revision, verdict, commands and findings in the ledger. Record each fix attempt against its finding and commit. The done gate does not count reviews.

### Fix

Address every finding in the ledger, including minor ones. Send fixes to the implementer with the failing case, or document why the finding does not apply. Re-run affected tests and refresh evidence before the next round. After `CHANGES_REQUESTED` or any further change to code, tests or requirements, get a fresh full review. Finish only after the minimum number of rounds, a final `APPROVED` on the resulting implementation and no unresolved blockers.

**Caps.** Count all rounds and fixes across resumes. If `build.review_rounds` leaves no room for a required review, or the same finding returns after `build.fix_attempts` fixes, stop. Tell the person what is open and leave the task in progress.

### Finish

1. Promote architectural rulings: `/botsman decide new` for each, then `botsman ledger <TASK> --promote Rn --to <DECISION>`. Ask the person first: a decision is theirs to accept.
2. Run the final checks for the reviewed change and read the actual results. Run the checks the project defines (format, lint, types, tests, contract checks; see CLAUDE.md). For database changes add the migration and database checks on isolated services. Run the AC-specific checks too. Report skips and any missing evidence.
3. Record the review count and remaining caveats in the ledger. Follow [work.md](work.md) once for `done`, including the gate, final commit and authorized handoff. If a ruling changes requirements or checks lead to edits, return to review before `done`.

## Rationalizations

| Excuse | Reality |
|---|---|
| "The implementer said DONE, so it is done" | A status is a claim. The review and the done gate are the check. |
| "One more round will fix it" | The cap exists because loops do not converge. Stop and ask. |
| "I'll fix this one line myself, faster" | In pod mode, send it to the implementer. In either mode a change after a review needs a fresh review. |
| "The reviewer's finding is out of scope" | Then say so in the ledger, with the reason, and tell the person. |
| "The tests passed on the implementer's side" | Run the checks yourself on the reviewed change and read the results. |

## When the session resets

Run `botsman session-start` if the host did not run it. Compare the plan's ledger, approvals, current diff and reviewed revisions. Regenerate missing briefs or packs. Resume at the first unverified step.
