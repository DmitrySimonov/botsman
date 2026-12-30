# /botsman add · next · take · done

The loop each developer runs: `next` → `take` → plan → code (by hand, or `/botsman build`) → PR → `done` → `next`.

Apply [orchestration.md](orchestration.md) first. Check for an existing claim. Follow the [publishing rules](orchestration.md#publishing) for each command.

## add [EPIC] <title>

One task outside a breakdown: a bug, a chore, a follow-up found during other work.

1. Pick the epic. Work that belongs to an epic goes there. A one-off goes to the backlog epic (`botsman config ids.backlog_epic`). If the project has none and the person wants one, create an epic from `docs/delivery/_templates/epic.md` (for example `E00-backlog`), set `ids.backlog_epic` to its ID and say so. That epic needs no discussion.
2. Pick the size with the person. `small` is for a change one person finishes in one sitting: at most `botsman config small.max_ac` AC, no contract, nothing another task waits on for its design. Everything else is `standard`. When in doubt, `standard`.
3. `botsman add [EPIC] "<title>" [--kind …] [--area …] [--size small|standard] [--touches a,b] [--blocked-by ID,ID]`. The script takes the next free ID and writes the file from the template.
4. Fill in Context, Requirements, Out of scope and the AC, to the AC standard in `docs/delivery/README.md`. A task in the backlog epic, or a small one, may have no `refs` and no `criteria`; its AC then trace to `own` or to a decision.
5. Show the task and wait for a yes. Then `botsman check`, and commit it on the base branch or with the work that found it, as the person prefers.

For several related tasks in one epic, use [breakdown --more](breakdown.md#adding-to-an-epic-that-has-tasks). For work with its own goal, add an epic ([discover.md](discover.md#one-more-epic)).

## next [area]

Run `botsman next [area]` and present the result. Do not re-rank by hand. When it lists **idle claims**, name them and their holders: the person decides whether to ask the holder or take one over. For each suggested task add one line on what it is, from its file. If nothing is ready, say why in one sentence, what is one step away, and which decisions or questions hold the most work and who has to answer them. Then give the steps under "What to do now" and offer to start the first one the person can do. In a project with no epics or no tasks that is `/botsman intake`, `discover`, `discuss` or `breakdown`, not `next` again.

## take <TASK>

**Step labels.** Title: `Taking <TASK>`

- Check that the task can be taken
- Check the task and its decisions
- Claim the task
- Write the plan
- Check the plan and show it for approval

In [the short lane](#the-short-lane) these replace the last two:

- Write the code, test first
- Review and fixes (leave it out when `botsman config small.min_reviews` is 0)
- Final checks and handoff

With `--take-over`, the first two are `Check that the task can be taken over` and `Read the plan, its ledger and the diff`.

**Steps.**

1. **Gate.** `botsman gate take <TASK>`. On FAIL, stop and say what blocks it, unless the person says to go ahead anyway. `botsman show <TASK>` prints the task's **lane**: whether it needs a plan and how many review rounds a build needs. Before editing, use the assigned `task/<ID>-<slug>` branch or create it from the current base in the agreed checkout.
2. **Definition of Ready** (`docs/delivery/README.md`). Fix what you can in the task file: missing trace or verify on an AC, vague wording, missing `touches`.
3. **Decisions.** `botsman show <TASK>` lists them in three tiers. Read the file of every **Must apply** decision and answer each one in **Decisions applied**: what it means for this task, or "does not apply" and why. Read **Also in scope** ones only where the task touches them. Check the requirements and AC against the decisions and fix conflicts. Set `decisions_synced` to today. If a decision looks wrong for this task, raise it; do not work around it.
4. **Claim it.** Set `owner` and commit the task change. When authorized, push and open a draft PR titled `<ID> · <title>` with `botsman pr-body <TASK>` as its body. If publishing is pending, report the missing draft claim. Local planning can continue.
5. **Plan.** A task whose lane says "no plan" skips this step and the next: go to [the short lane](#the-short-lane). Otherwise: `botsman brief <TASK>` writes `.botsman/work/<TASK>/brief.md` with everything the plan needs. Write the plan from `docs/delivery/_templates/plan.md` to `docs/delivery/epics/<E>/plans/<TASK>.md`:
   - `files`: every file the plan creates or changes. A path ending in `/` covers a folder.
   - Steps of a few minutes each, test first: write the failing test, run it and see it fail, write the code, run it and see it pass, commit. Each step heading names the AC it proves: `### Step 2 · AC1, AC3 · Guard outside calls`. Every AC is proved by some step.
   - If the task publishes a contract, the contract is step 1.
   - Exact paths, exact commands, and the result each command should give.
6. **Plan gate.** `botsman gate plan <TASK>`: every must-apply decision answered, every AC in a step, files listed, and file overlap with work in flight (`botsman conflicts`). Talk overlaps through with the person (someone else's branch changes the same file). Then show the plan and wait for a yes. Record it for this version: `botsman approve <TASK> --by "<name>" --words "<what they said>"`. Commit the approved plan. A later change to the plan or the task text needs a new yes. Push only when authorized.

After the claim and plan approval, a person can write code by hand or run `/botsman build <TASK>` ([build.md](build.md)) for an agent build.

### take <TASK> --take-over

Only when the person asks for it, for a task someone else holds. `botsman gate take <TASK>` shows the holder and the days without activity; a claim past `botsman config claims.stale_days` is idle.

1. Confirm with the person that the holder agreed, or cannot be reached and the person accepts that. Say so in the task's Log.
2. `botsman gate take <TASK> --take-over` must pass.
3. Fetch and continue on the existing branch. Never open a second branch or PR for the task. Read the plan, its ledger and the diff before changing anything, and keep an approved plan unless the person wants a new one.
4. Set `owner`, add a Log line (`taken over from <holder>, <date>`), and a ledger entry when there is a plan. Commenting on or reassigning the PR is publishing: do it when authorized.

### The short lane

For a task with `size: small` (config `small`). The claim, the decisions step and the evidence gate are the same; the plan and the agent pod are not needed.

1. After the claim, say in two or three lines what you will change and which test proves each AC. No plan file, no approval step, unless the person asks for one.
2. Work test first in the main session: failing test, code, passing test, one commit per AC or per logical step.
3. Stop and tell the person when the change grows past its size: a fourth AC, a contract, a module outside `touches`, or a call that would be an architectural ruling. The task becomes `standard` (set `size`, write the plan) or the extra work becomes a new task (`/botsman add`).
4. Review: at least `botsman config small.min_reviews` round(s). Run `botsman review-pack <TASK>` and give a fresh `botsman-reviewer` the pack and the diff range. Fix blocking findings and record the verdict in the task's Log. With `min_reviews` at 0, say that no agent review ran.
5. `/botsman done <TASK>` as below.

## While working

- **Ledger.** Record what happens in the plan's `## Ledger`: `botsman ledger <TASK> --add "<what happened>"`. A judgment call the plan did not settle is a **ruling**: `botsman ledger <TASK> --ruling "<the call and why>"`. Add `--architectural` when it changes a module boundary, a table, a contract, a cross-cutting pattern or anything another task will meet.
- **Architectural rulings become decisions.** Run `/botsman decide new` for each, then `botsman ledger <TASK> --promote Rn --to <DECISION>`. `done` refuses while one is not promoted.
- **New work is a new task**, never a silent extension of this one.

## done <TASK>

**Step labels.** Title: `Finishing <TASK>`

- Collect evidence for each criterion
- Check that the task can be closed
- Check the docs and the Definition of Done
- Mark the task as done
- Hand off and show what is next

For an agent build, check the ledger against [build.md](build.md) before finishing. Resume missing reviews or fixes first, even if `botsman gate done` already passes.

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
2. **Gate.** `botsman gate done <TASK>`: evidence for every AC, decision coverage, the plan proves every AC, no unpromoted architectural ruling, not stale. Fix every FAIL.
3. **Definition of Done** (`docs/delivery/README.md`): docs updated if the design changed, copy check, migrations. Review by another developer is optional: the person asks for one when they want it.
4. Set `status: done` and add a Log line. If the task has `contract: pending` and the contract is merged, set `contract: merged` (do this as soon as the contract merges, even before the task is done).
5. Run `botsman check` and commit any changes. An explicit `/botsman done` request authorizes the handoff and automatic sync. Push outstanding commits, refresh the PR body (`botsman pr-body <TASK>`) and mark a draft ready (`gh pr ready`). Verify the result. If publishing is restricted, report the pending steps. The person merges once CI is green. If a review asks for changes, fix them on the branch, update evidence, repeat the applicable review and run `botsman gate done <TASK>` again.
6. Run `botsman next` and tell the person what the merge will unblock and what to take next. If it was the epic's last task, suggest `/botsman verify <EPIC>` once it is merged.
