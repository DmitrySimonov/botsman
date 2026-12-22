# /bosun next · take · done

The loop each developer runs: `next` → `take` → plan → code (by hand, or `/bosun build`) → PR → `done` → `next`.

Apply [orchestration.md](orchestration.md) first. Check for an existing claim. Follow the [publishing rules](orchestration.md#publishing) for each command.

## next [area]

Run `bosun next [area]` and present the result. Do not re-rank by hand. For each suggested task add one line on what it is, from its file. If nothing is ready, say what is one step away and which decisions or questions hold the most work, and who has to answer them.

## take <TASK>

1. **Gate.** `bosun gate take <TASK>`. On FAIL, stop and say what blocks it, unless the person says to go ahead anyway. Before editing, use the assigned `task/<ID>-<slug>` branch or create it from the current base in the agreed checkout.
2. **Definition of Ready** (`docs/delivery/README.md`). Fix what you can in the task file: missing trace or verify on an AC, vague wording, missing `touches`.
3. **Decisions.** `bosun show <TASK>` lists them in three tiers. Read the file of every **Must apply** decision and answer each one in **Decisions applied**: what it means for this task, or "does not apply" and why. Read **Also in scope** ones only where the task touches them. Check the requirements and AC against the decisions and fix conflicts. Set `decisions_synced` to today. If a decision looks wrong for this task, raise it; do not work around it.
4. **Claim it.** Set `owner` and commit the task change. When authorized, push and open a draft PR titled `<ID> · <title>` with `bosun pr-body <TASK>` as its body. If publishing is pending, report the missing draft claim. Local planning can continue.
5. **Plan.** `bosun brief <TASK>` writes `.bosun/work/<TASK>/brief.md` with everything the plan needs. Write the plan from `docs/delivery/_templates/plan.md` to `docs/delivery/epics/<E>/plans/<TASK>.md`:
   - `files`: every file the plan creates or changes. A path ending in `/` covers a folder.
   - Steps of a few minutes each, test first: write the failing test, run it and see it fail, write the code, run it and see it pass, commit. Each step heading names the AC it proves: `### Step 2 · AC1, AC3 · Guard outside calls`. Every AC is proved by some step.
   - If the task publishes a contract, the contract is step 1.
   - Exact paths, exact commands, and the result each command should give.
6. **Plan gate.** `bosun gate plan <TASK>`: every must-apply decision answered, every AC in a step, files listed, and file overlap with work in flight (`bosun conflicts`). Talk overlaps through with the person (someone else's branch changes the same file). Then show the plan and wait for a yes. Commit the approved plan. Push only when authorized.

After the claim and plan approval, a person can write code by hand or run `/bosun build <TASK>` ([build.md](build.md)) for an agent build.

## While working

- **Ledger.** Record what happens in the plan's `## Ledger`: `bosun ledger <TASK> --add "<what happened>"`. A judgment call the plan did not settle is a **ruling**: `bosun ledger <TASK> --ruling "<the call and why>"`. Add `--architectural` when it changes a module boundary, a table, a contract, a cross-cutting pattern or anything another task will meet.
- **Architectural rulings become decisions.** Run `/bosun decide new` for each, then `bosun ledger <TASK> --promote Rn --to <DECISION>`. `done` refuses while one is not promoted.
- **New work is a new task**, never a silent extension of this one.

## done <TASK>

For an agent build, check the ledger against [build.md](build.md) before finishing. Resume missing reviews or fixes first, even if `bosun gate done` already passes.

Run it on the task branch, as the last commit of the task's PR, before the merge. Then the merge itself closes the task: the task file reaches the base branch with `status: done`, and the board moves the card to Done. Never mark a task done in a separate commit after the merge.

1. **Evidence.** For each AC, run the test or check that proves it, in this session, and read the output. Add the evidence under the AC:

   ```markdown
   - [x] **AC1** · ADR-006/C1 · unit — Calling a provider adapter inside an open transaction throws, and the transaction rolls back.
     → test: packages/core/test/context.test.ts "throws inside a transaction"
   ```

   | Verify | Evidence |
   |---|---|
   | unit, integration, e2e, contract | `→ test: <path> "<test name>"` or `→ ci: <link to the run>` |
   | manual | `→ manual: <what was checked, where, by whom, date>` |
   | review | `→ review: PR #<n>` |
   | doc | `→ doc: <path>` |

   Then tick the AC.
2. **Gate.** `bosun gate done <TASK>`: evidence for every AC, decision coverage, the plan proves every AC, no unpromoted architectural ruling, not stale. Fix every FAIL.
3. **Definition of Done** (`docs/delivery/README.md`): docs updated if the design changed, copy check, migrations. Review by another developer is optional: the person asks for one when they want it.
4. Set `status: done` and add a Log line. If the task has `contract: pending` and the contract is merged, set `contract: merged` (do this as soon as the contract merges, even before the task is done).
5. Run `bosun check` and commit any changes. An explicit `/bosun done` request authorizes the handoff and automatic sync. Push outstanding commits, refresh the PR body (`bosun pr-body <TASK>`) and mark a draft ready (`gh pr ready`). Verify the result. If publishing is restricted, report the pending steps. The person merges once CI is green. If a review asks for changes, fix them on the branch, update evidence, repeat the applicable review and run `bosun gate done <TASK>` again.
6. Run `bosun next` and tell the person what the merge will unblock and what to take next. If it was the epic's last task, suggest `/bosun verify <EPIC>` once it is merged.
