# /botsman regatta <TASK>

Several agents build the same approved task from the same commit, without seeing each other. The script runs the same checks on every result, an evaluator compares the ones that pass, and the person chooses. It replaces the implement and refactor steps of [build.md](build.md). The claim, the plan, the gates, the review rounds and `done` stay as they are.

It costs a multiple of a normal build. Offer it when a task has several reasonable solutions and picking well is worth that: a performance problem, difficult logic, a bug with an unclear cause, a refactoring behind a fixed contract. For anything else, say so and use `/botsman build`.

| Command | Does |
|---|---|
| `/botsman regatta <TASK> [--candidates N]` | Prepares, runs and compares the candidates, and ends with a report and a question |
| `/botsman regatta status <TASK>` | Where the run stands, results so far, the next step |
| `/botsman regatta resume <TASK>` | Goes on after an interruption. Settled candidates are not started again |
| `/botsman regatta adopt <TASK> <C>` | Puts the chosen candidate on the task branch |
| `/botsman regatta cancel <TASK>` | Stops the run and keeps what it has |
| `/botsman regatta clean <TASK>` | Lists the worktrees and branches of finished runs, and removes them on a yes |

`<C>` is a candidate, such as `C02`. When the task has had more than one run on this machine, name the run too: `r2/C02`. The script says so when it needs it, and the next steps it prints always have the full name.

Below, `botsman` stands for `node tools/botsman/botsman.mts`. `botsman regatta status <TASK>` always names the next step: follow it when in doubt.

## Before the run

1. **Task and branch.** The task is taken ([work.md](work.md)), and this checkout is on its `task/…` branch.
2. **The plan leaves a choice.** Steps say what must exist, not which functions to write, and `files` names folders where a candidate may add files. Add a `## Regatta` section:

   ```markdown
   ## Regatta
   - **Open:** how duplicate events are detected and stored
   - **Fixed:** the contract `events.accept`, table `events.events`, ADR-006
   - **Test:** `packages/events/test/dedupe.test.ts` · AC1, AC2 · baseline fails: "accepted twice"
   - **Test:** `packages/events/test/accept.test.ts` · baseline passes
   - **Check:** types · baseline fails: "has no exported member"
   - **Judge:** AC3 · the audit entry names the original event
   - **Metric:** p95 latency · ms · lower is better · `node bench/accept.mjs`
   - **Protect:** `bench/accept.mjs`
   ```

   | Line | Meaning |
   |---|---|
   | Open | What the candidates decide. At least one |
   | Fixed | What nobody may change |
   | Test | A shared test file, run with config `verify.test_command`, and the AC it proves |
   | Check | A command, or the name of one in config `regatta.checks`. Checks in the config always run, with the command of the config, and need a line only when they fail on the baseline |
   | Judge | An AC no command can prove. The evaluator gives the verdict |
   | Metric | One number, the last line the command prints. Optional: leave it out when the task has none |
   | Protect | More files a candidate must not change, such as the benchmark and its data |

   Every AC is in a Test, Check or Judge line. Paths are exact files or folders; patterns such as `*` do not work, here or in config `regatta.protected`.

   Tests and test helpers that exist already are fixed for everyone, because the shared tests may load them. When a candidate has to change one, the plan names that very file in `files`; a folder there is not enough.
3. **What the baseline does.** Each Test and Check line says it. New behaviour or a bug: `baseline fails: "…"` with a part of the message, so that a test that breaks for another reason is caught. A refactoring, or behaviour that must stay: `baseline passes`. Often a plan has both.
4. **What the checks share.** A worktree separates files and nothing else. Config `regatta.resources` lists every database, cache, port and outside service the tests use; the run does not start until it is set. Ask the person when you do not know, and never write `[]` to get past the question.
   - Separable: `{ "name": "database", "env": { "DATABASE_URL": "postgres://localhost/shop_{lane}" }, "up": "createdb shop_{lane}", "down": "dropdb --if-exists shop_{lane}" }`. A port needs only `"env": { "PORT": "{port}" }`.
   - Not separable: `{ "name": "payment sandbox", "exclusive": true, "up": "npm run sandbox:reset" }`. Candidates then run one at a time, and a Regatta in another checkout that lists the same name waits. When the script says who is using it, tell the person: do not cancel somebody else's run.
   - The checks get no variables from the shell except the basics and the names in `regatta.pass_env`. Never pass the name of a production credential.
5. **The yes.** Show the plan with this section, the number of candidates and that it costs about that many builds. On the person's yes to this version, record their words: `botsman approve <TASK> --by "<name>" --words "<what they said>"`. The yes covers this plan and task text only; after any change, show it and ask again. That holds during the run too: when the plan or the task changes, or a gate closes, no further candidate starts and none is adopted until the change is undone. Never record a yes nobody gave, and never take a commit for one.
6. **The shared tests.** Step 1 of the plan. A `botsman-implementer` writes them on the task branch, against the fixed contract and not against one solution, and commits them. Here the step ends when they behave on the baseline as the plan says, not when they pass. Give them helpers of their own: what they load is part of the verdict. Commit the plan with the approval too.

## Run

1. `botsman regatta <TASK> [--candidates N] [--focus "…"]`. It checks the gates and the approval, runs the shared checks on the baseline, and makes one worktree and branch per candidate. On a FAIL, fix the cause; do not route around it. If it stops at the setup, a resource or a port, no candidate has started: fix the cause and `regatta resume <TASK>`, or, when the config or a file had to change, commit that and start again. `--focus` gives one candidate a direction and can be repeated, one for each. Without it the candidates find their own, and with a small task they may well arrive at the same one. When the plan leaves clearly different ways, name them to the person and offer one for each candidate.
2. For each candidate the script says to start:
   - `botsman regatta begin <TASK> <C> [--model M]` starts its clock and prints its card. It refuses more than config `regatta.parallel` at once.
   - Start a fresh `botsman-candidate` agent ([role](../../../../.claude/agents/botsman-candidate.md)) with **only** the path of its card. Use the model of `models.implementer` ([model selection](orchestration.md#model-selection)), and say in `--model` which one it was. Do not use a worktree feature of the host: the script made the worktree. Say nothing about the other candidates.
   - An agent that asks for something gets an answer only if every candidate gets the same one.
3. When an agent ends, save its JSON report to a file under `.botsman/work/<TASK>/` and run `botsman regatta submit <TASK> <C> --report <file>`. Add `--usage "…"` when the host reports tokens or cost. If the script refuses (uncommitted work, a merge, a report about another commit), resume the same agent with the message.
   - `BLOCKED`, or nothing usable: `submit <TASK> <C> --failed "<why>"`.
   - Over its time: stop the agent if the host can. Then submit its last commit; the script takes the newest one made in time. Without any, `--timed-out`.
4. When all are settled: `botsman regatta verify <TASK>`. The script checks each commit in a clean copy, one after another, and takes the measurements. Let nothing else heavy run meanwhile. If it stops because of a port, a resource or the setup, nobody failed: fix that and run it again.
5. With at least one candidate left, start one fresh `botsman-evaluator` ([role](../../../../.claude/agents/botsman-evaluator.md), model `models.reviewer`) with the path of `evaluation-pack.md` and nothing else. Do not tell it who wrote what or which one you like. It tries things with `regatta exec <TASK> <C> -- <command>`, which for a candidate that passed runs in the clean copy, with resources of its own. Save its JSON to a file and run `botsman regatta evaluate <TASK> --file <file>`. If the script refuses the JSON, send the reason back to the evaluator; do not edit the verdict, and never reuse one from an earlier run: each verdict names the commit it is about.

## Report and ask

Show the person the table of `report.md`, the reason for the recommendation, what is wrong with the ones that failed, and anything under "Worth knowing". Use only numbers from the report. Then ask which one to adopt, or none.

`NO_WINNER` and `TIE` are results. Do not start another run by yourself, and do not turn a tie into a winner. The person may choose any candidate that passed, not only the recommended one. A mix of two is new work: a changed plan, a new yes, its own checks.

## Adopt

Only on the person's yes to one candidate: `botsman regatta adopt <TASK> <C> --by "<name>" --words "<what they said>"`.

The script checks that the task branch and the plan are still the ones the run started from, prepares the commits in a separate copy, and moves the task branch in one step. If it was cut off, run the same command again: it looks at where the branch is and goes on, and never picks a commit twice. When a file of the person's is in the way, it stops and names it; nothing is overwritten. After a cut-off it may say that it kept a copy of a file: pass that on. When it stops with a reason, tell the person. Do not cherry-pick, reset or force anything yourself.

Then go on in [build.md](build.md) at **Review**, with these steps first:

1. Record evidence under each AC, from tests you or a `botsman-implementer` run now on the task branch. A result from the comparison is not evidence for `done`. Commit it with the ledger.
2. Architectural calls of the candidate are in the ledger as rulings. They become decisions before `done`, as always.
3. All review rounds of a build, counted from zero, with fresh reviewers. The evaluation is not a review round. Fixes go to a `botsman-implementer` on the task branch.
4. The final checks, `done` and the handoff under the usual [publishing rules](orchestration.md#publishing). Nothing in a Regatta pushes, merges or opens a pull request.

## When the session resets

`botsman regatta resume <TASK>` puts back missing worktrees, finishes what a cut-off command left undone and says what is next. Agents of the old session are gone unless your host says otherwise: start a lost one again with `begin … --again` (once), on its own worktree with the commits it has. The run lives on this machine only. The ledger, which is shared, has its start, its result and the choice.

## Limits to say out loud

- The script cannot stop an agent. It refuses its test commands after the deadline or a cancel, and stops the one a candidate is running. Whether the agent itself can be stopped depends on the host.
- Tokens and cost are known only when the host reports them. Otherwise the report says so.
- Agents are told not to push and not to leave their worktree. Permissions on this machine are what enforces it.
- One run uses one host. Claude Code and Codex are not mixed in it.

## Rationalizations

| Excuse | Reality |
|---|---|
| "The plan is committed, so it is approved" | A commit shows that a file was saved. Ask, and record the words. |
| "The baseline test fails, as it should" | For which reason? A missing database also fails. |
| "They have their own worktrees, so they are isolated" | They share the database, the cache and the ports until the config says otherwise. |
| "C02 is a little faster" | Only if the report calls it measurable. |
| "C03 failed one test, but it is the best design" | It cannot win. The person can plan its idea as new work. |
| "The candidate was checked and compared, one review is enough" | The rounds of a build start now. |
