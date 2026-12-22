# /bosun build <TASK>

Build a taken task with agents: an implementer writes the code from the plan, a reviewer checks it, and you (the orchestrator) run the loop, keep the ledger and talk to the person. You do not write product code yourself here. Your context stays small, and each agent starts fresh from files.

## Before the loop

1. Follow [orchestration.md](orchestration.md) for checkout, permissions and dispatch. A new task needs its branch and initial draft claim through [work.md](work.md). For follow-up on an existing open PR, preserve its current state.
2. `bosun gate plan <TASK>` passes and the person approved the plan. Iron law 2: no plan, no build.
3. `bosun brief <TASK>` writes `.bosun/work/<TASK>/brief.md`.
4. `bosun config build` and `bosun config models`: the review rounds, the fix attempts, and the model for each role.
5. `bosun ledger <TASK> --add "orchestrator · build started"`.

## The loop

```
implement → refactor → review 1 → fixes if needed → review 2 → (fixes → re-review if needed) → done gate → handoff
```

### Implement

Start a `bosun-implementer` using the [model selection rules](orchestration.md#model-selection). Give it the task ID, brief path, plan path, base revision and remaining steps. It works on the current branch, one commit per step, test first.

### Refactor

The same implementer runs [one cleanup pass](../../../../.claude/agents/bosun-implementer.md#refactor-before-review) after tests pass and before recording evidence. On resume, reuse a recorded pass. This adds no agent or review round.

### Check the report

| Status | Meaning | What you do |
|---|---|---|
| `DONE` | Every step done, tests pass, evidence written under each AC | Review |
| `DONE_WITH_CONCERNS` | Done, with doubts it lists | Read the concerns. Correctness or scope doubts: settle them with the person first. Notes: review |
| `NEEDS_CONTEXT` | Something it needs is missing from the brief and the files | Find it, or ask the person. Then resume the same agent (SendMessage) with the answer |
| `BLOCKED` | It cannot go on: a decision looks wrong, the plan does not fit the code, a dependency is missing | Do not retry. Tell the person and stop |

Record each status with `bosun ledger <TASK> --add "implementer · <STATUS> · <one line>"`. Before review, include the refactor outcome and check results, even when no edits were needed. Check the ledger for rulings already recorded. Add missing ones with `bosun ledger <TASK> --ruling …` (`--architectural` where it applies).

### Review

**Run at least two sequential, independent rounds**, even if the first is clean. For each round, check `git status --short` and record `git rev-parse HEAD`. The pack compares commits, so ensure the intended implementation, tests and evidence are committed. Keep unrelated user changes out of the review. Pause writes, regenerate `bosun review-pack <TASK>` and give a fresh `bosun-reviewer` the task and plan paths, revision, full diff range and `.bosun/work/<TASK>/review-pack.md`. Both rounds cover the entire change.

Use the [model selection rules](orchestration.md#model-selection) and the round count in the ledger, including after a resume.

1. **Round one** (`models.reviewer`) focuses on AC evidence, decision compliance, scope and negative cases.
2. **Round two** (`models.second_reviewer`) independently traces integration with callers, shared contracts, failure paths and regressions, including any fixes.
3. If another review is needed within the cap, use a fresh `models.reviewer` agent to check the full change and the fixes.

Each reviewer checks the spec then code quality. Those two passes count as **one** round. The reviewer returns one verdict.

- `APPROVED`, or
- `CHANGES_REQUESTED` with numbered findings, each marked `blocking` or `minor`, with file and line.

Record the round, actual model, reviewed revision, verdict, commands and findings in the ledger. Record each fix attempt against its finding and commit. The done gate does not count reviews.

### Fix

Address every finding in the ledger, including minor ones. Send fixes to the implementer with the failing case, or document why the finding does not apply. Re-run affected tests and refresh evidence before the next round. After `CHANGES_REQUESTED` or any further change to code, tests or requirements, get a fresh full review. Finish only after at least two rounds, a final `APPROVED` on the resulting implementation and no unresolved blockers.

**Caps.** Count all rounds and fixes across resumes. If `build.review_rounds` leaves no room for a required review, or the same finding returns after `build.fix_attempts` fixes, stop. Tell the person what is open and leave the task in progress.

### Finish

1. Promote architectural rulings: `/bosun decide new` for each, then `bosun ledger <TASK> --promote Rn --to <DECISION>`. Ask the person first: a decision is theirs to accept.
2. Run the final checks for the reviewed change and read the actual results. Run the checks the project defines (format, lint, types, tests, contract checks; see CLAUDE.md). For database changes add the migration and database checks on isolated services. Run the AC-specific checks too. Report skips and any missing evidence.
3. Record the review count and remaining caveats in the ledger. Follow [work.md](work.md) once for `done`, including the gate, final commit and authorized handoff. If a ruling changes requirements or checks lead to edits, return to review before `done`.

## Rationalizations

| Excuse | Reality |
|---|---|
| "The implementer said DONE, so it is done" | A status is a claim. The review and the done gate are the check. |
| "One more round will fix it" | The cap exists because loops do not converge. Stop and ask. |
| "I'll fix this one line myself, faster" | Then nobody reviewed it. Send it to the implementer. |
| "The reviewer's finding is out of scope" | Then say so in the ledger, with the reason, and tell the person. |
| "The tests passed on the implementer's side" | Run the checks yourself on the reviewed change and read the results. |

## When the session resets

Run `bosun session-start` if the host did not run it. Compare the plan's ledger, approvals, current diff and reviewed revisions. Regenerate missing briefs or packs. Resume at the first unverified step.
