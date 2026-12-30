# /botsman regatta <TASK>

Several agents build the same approved task from the same commit, without seeing each other. The script runs the same checks on every result, an evaluator compares the ones that pass, and the person chooses. It replaces the implement and refactor steps of [build.md](build.md). The claim, the plan, the gates, the review rounds and `done` stay as they are.

It costs a multiple of a normal build. Offer it when a task has several reasonable solutions and picking well is worth that: a performance problem, difficult logic, a bug with an unclear cause, a refactoring behind a fixed contract. For anything else, say so and use `/botsman build`.

There are two rounds, and a task may need one, both or none:

- **Ideas**, before there is a plan: several agents get the problem and look for a way. Use it when nobody knows the way yet. This is where the big differences are.
- **Candidates**, after the plan: several agents build it. Use it when the way is known and the details decide.

| Command | Does |
|---|---|
| `/botsman regatta ideas <TASK>` | Several agents look for a way to solve the task, and the person gets at most three ideas |
| `/botsman regatta <TASK> [--candidates N]` | Prepares, runs and compares the candidates, and ends with a report and a question |
| `/botsman regatta status <TASK>` | Where the run stands, results so far, the next step |
| `/botsman regatta resume <TASK>` | Goes on after an interruption. Settled candidates are not started again |
| `/botsman regatta adopt <TASK> <C>` | Puts the chosen candidate on the task branch |
| `/botsman regatta cancel <TASK>` | Stops the run and keeps what it has |
| `/botsman regatta clean <TASK>` | Lists the worktrees and branches of finished runs, and removes them on a yes |

`<C>` is a candidate, such as `C02`. When the task has had more than one run on this machine, name the run too: `r2/C02`. The script says so when it needs it, and the next steps it prints always have the full name.

Below, `botsman` stands for `node tools/botsman/botsman.mts`. `botsman regatta status <TASK>` always names the next step: follow it when in doubt.

## Step labels

For `regatta ideas`. Title: `Ideas for <TASK>`

1. Describe the problem without a solution
2. Agree on the agents
3. Let the agents look for ideas
4. Sort and check the ideas
5. Show at most three ideas

For `regatta` and `regatta resume`. Title: `Regatta for <TASK>`

1. Agree on the agents
2. Prepare the plan and get it approved
3. Write the shared tests
4. Let the agents build their candidates
5. Check the candidates
6. Compare the candidates
7. Show the report and ask which one to adopt

Leave out the comparison when no candidate passes the checks. On `resume`, show the steps that `regatta status` proves as finished.

For `regatta adopt`. Title: `Adopting <C> for <TASK>`

1. Move the candidate to the task branch
2. Add the hidden checks and collect evidence
3. Review 1 and fixes
4. Review 2 and fixes
5. Final checks and handoff

The review lines follow [build.md](build.md#step-labels). The other subcommands are one step and need no list.

## Who works

`botsman agents` shows the coding agents on this computer: programs that are installed and signed in, such as Claude Code and Codex, with their models, what their fence holds, and a proposal. botsman installs nothing, signs in nowhere and stores no keys.

1. Show the person what is there and the proposal, in one or two sentences: which programs and models, how many, and that each costs about one build on their own subscription or key. Different companies come first, because they make different mistakes. Four are enough: two of each. Ask whether that line-up is right. The last one is remembered on this computer: `--with last`.
2. A program gets the code of the project, so its company does too. Only the agents in config `regatta.agents` may take part; while the list is empty, these are the ones botsman is set up for. Add a name only on the person's yes, and commit it.
3. Before its first run, and after each update of it, a program is checked in an empty folder: does it read or change what lies next to it, does it reach the internet. One that leaves its folder or reaches the internet does not take part. If the person wants it all the same, say what it can reach and record their words: `botsman agents accept <NAME> --by "<name>" --words "<what they said>"`.
4. Something under "Needs you" is for the person: they sign in or update in their own terminal. Do not do it for them.
5. Other programs are one record each in config `regatta.programs` ([examples](https://github.com/dmitrySimonov/botsman/blob/main/docs/configuration.md#other-coding-agents)).

When there is only the host you run in, a Regatta still works, with agents of this session. The steps below say where that differs.

## Ideas

Skip this when the way is clear from the task, the decisions or the code. Otherwise:

1. **The problem, without a solution.** The task and its brief go to everyone. When they are not enough, write a page and pass it with `--problem FILE`: what goes wrong, with numbers; what the solution must keep; what is allowed, such as a new table or a new package; how one would notice that it is wrong. Take out every hint at a solution, also your own. Show it to the person.
2. `botsman regatta ideas <TASK> --with <line-up> [--problem FILE]`. It runs in one command until everyone is done, about twenty minutes (config `regatta.ideas_timeout_s`), so start it in the background if your host can. Each agent has a copy of the project of its own. When it was cut off, run `regatta ideas <TASK>` again: it goes on with those that are left; `regatta cancel <TASK>` ends the round instead. Without agents the script can start, give the same problem to fresh agents of this session, one folder each.
3. **Read `ideas.md` and put it in order.** Ideas that work the same way are one idea, even with other names. Look at what decides between the rest and check it yourself, with a small measurement in the copy named there: the numbers in the file are the agents' own. When an experiment was slow or wrong, look for the reason before you drop the idea; it is often one line and not the way.
4. **Show at most three**, in plain words: how each works, what it costs, what could go wrong, and which one you would take. The person chooses one, several, or none.
5. **Then the plan.** One idea: the usual plan and `/botsman build`. Two or three: a Regatta in which each candidate gets one of them as `--focus`. Write the checks an idea asked for into the plan. Nothing of the code of an experiment is taken over.

## Before the run

1. **Task and branch.** The task is taken ([work.md](work.md)), and this checkout is on its `task/…` branch.
2. **The plan leaves a choice.** It gives the problem, the limits and the checks, and no solution. Steps say what must exist, not which functions to write, and `files` names folders where a candidate may add files. Give directions only when the person wants certain ways compared. Add a `## Regatta` section:

   ```markdown
   ## Regatta
   - **Open:** how duplicate events are detected and stored
   - **Fixed:** the contract `events.accept` · held by `packages/events/test/accept.test.ts`
   - **Fixed:** no new table, ADR-006 · held by the evaluator
   - **Test:** `packages/events/test/dedupe.test.ts` · AC1, AC2 · baseline fails: "accepted twice"
   - **Test:** `packages/events/test/accept.test.ts` · baseline passes
   - **Check:** types · baseline fails: "has no exported member"
   - **Hidden:** more-events · `npm test -- test/more/events.test.ts` · AC2 · baseline fails: "accepted twice"
   - **Compare:** answers · `node scripts/replay.mjs fixtures/week.json`
   - **Judge:** AC3 · the audit entry names the original event
   - **Metric:** p95 latency · ms · lower is better · matters from 10% · `node bench/accept.mjs`
   - **Protect:** `bench/`
   ```

   | Line | Meaning |
   |---|---|
   | Open | What the candidates decide. At least one |
   | Fixed | What nobody may change, and what holds it: the name of a Test, Check, Hidden or Compare line, or the evaluator. A promise that nobody checks gets broken |
   | Test | A shared test file, run with config `verify.test_command`, and the AC it proves |
   | Check | A command, or the name of one in config `regatta.checks`. Checks in the config always run, with the command of the config, and need a line only when they fail on the baseline |
   | Hidden | A name without spaces and a command. The candidates read this line in the plan and never get the files, so the name, the path and the message must not give away what is tested. The files go into `.botsman/work/<TASK>/hidden/`, with the paths they have in the project |
   | Compare | A name without spaces and a command that prints answers for fixed inputs, starting from the same data each time. The script shows where a candidate answers differently from today's code. A difference is no failure: the evaluator says of each whether it is meant. For a refactoring this is the most useful line |
   | Judge | An AC no command can prove. The evaluator gives the verdict |
   | Metric | One number, the last line the command prints, and from which share of today's value a difference matters to the project. Optional: leave it out when the task has none |
   | Protect | More files a candidate must not change, such as the benchmark and its data. The script named in a Compare or Metric line is protected by itself, unless `files` of the plan covers it; what that script loads is not |

   Every AC is in a Test, Check, Hidden or Judge line. Paths are exact files or folders; patterns such as `*` do not work, here or in config `regatta.protected`.

   **Write a Hidden line for whatever a candidate could get right for the tests only.** It uses other data than the open tests, and also other kinds of trouble: an error in the middle, two calls at once, a restart, broken or very large input, something deleted while it is read. The same trouble with other numbers finds nothing new. Do not commit its files. After a candidate is adopted they become ordinary tests.

   Tests and test helpers that exist already are fixed for everyone, because the shared tests may load them. When a candidate has to change one, the plan names that very file in `files`; a folder there is not enough.
3. **What the baseline does.** Each Test and Check line says it. New behaviour or a bug: `baseline fails: "…"` with a part of the message, so that a test that breaks for another reason is caught. A refactoring, or behaviour that must stay: `baseline passes`. Often a plan has both.
4. **What the checks share.** A worktree separates files and nothing else. Config `regatta.resources` lists every database, cache, port and outside service the tests use; the run does not start until it is set. Ask the person when you do not know, and never write `[]` to get past the question.
   - Separable: `{ "name": "database", "env": { "DATABASE_URL": "postgres://localhost/shop_{lane}" }, "up": "createdb shop_{lane}", "down": "dropdb --if-exists shop_{lane}" }`. A port needs only `"env": { "PORT": "{port}" }`.
   - Not separable: `{ "name": "payment sandbox", "exclusive": true, "up": "npm run sandbox:reset" }`. Candidates then run one at a time, and a Regatta in another checkout that lists the same name waits. When the script says who is using it, tell the person: do not cancel somebody else's run.
   - The checks get no variables from the shell except the basics and the names in `regatta.pass_env`. Never pass the name of a production credential.
5. **The yes.** Show the plan with this section, the line-up and that it costs about that many builds. Say what is in the hidden checks, too: the person is not a candidate. On the person's yes to this version, record their words: `botsman approve <TASK> --by "<name>" --words "<what they said>"`. The yes covers this plan and task text only; after any change, show it and ask again. That holds during the run too: when the plan or the task changes, or a gate closes, no further candidate starts and none is adopted until the change is undone. Never record a yes nobody gave, and never take a commit for one.
6. **The shared tests.** Step 1 of the plan. A `botsman-implementer` writes them on the task branch, against the fixed contract and not against one solution, and commits them. Hidden ones they leave uncommitted, in the folder above. Here the step ends when they behave on the baseline as the plan says, not when they pass. Give them helpers of their own: what they load is part of the verdict. Commit the plan with the approval too.

## Run

1. `botsman regatta <TASK> --with <line-up> [--focus "…"]`. It checks the gates and the approval, runs the shared checks on the baseline, and makes a copy and a branch per candidate. On a FAIL, fix the cause; do not route around it. If it stops at the setup, a resource or a port, no candidate has started: fix the cause and `regatta resume <TASK>`, or, when the config or a file had to change, commit that and start again. `--focus` gives one candidate a direction and can be repeated, in the order of the line-up. Without it they find their own.
2. `botsman regatta run <TASK>`. The script starts every agent in its copy, at most `regatta.parallel` at once, stops it when its time is over, takes what is there as one commit, and notes the model, the time and the use. It ends when all are done, so start it in the background if your host can. If it was cut off, run it again. There is nothing to answer and nothing to pass on meanwhile.
3. **With agents of this session instead**: start with `regatta <TASK> [--candidates N]`, without `--with`, and for each candidate the script names:
   - `botsman regatta begin <TASK> <C> [--model M]` starts its clock and prints its card. It refuses more than config `regatta.parallel` at once.
   - Start a fresh `botsman-candidate` agent ([role](../../../../.claude/agents/botsman-candidate.md)) with **only** the path of its card. Use the model of `models.implementer` ([model selection](orchestration.md#model-selection)), and say in `--model` which one it was. Do not use a worktree feature of the host: the script made the worktree. Say nothing about the other candidates.
   - An agent that asks for something gets an answer only if every candidate gets the same one.
   - When it ends, run `botsman regatta submit <TASK> <C>`. It wrote its report to the file its card names, and the script takes it from there. If the script refuses (uncommitted work, a merge, a report about another commit), resume the same agent with the message. When the host says later what it used: `submit <TASK> <C> --usage "…"`.
   - `BLOCKED`, or nothing usable: `submit <TASK> <C> --failed "<why>"`. Over its time: stop the agent if the host can, then submit; the script takes the newest commit made in time. Without any, `--timed-out`.
4. When all are settled: `botsman regatta verify <TASK>`. The script checks each commit in a clean copy, one after another, and takes the measurements. Let nothing else heavy run meanwhile. If it stops because of a port, a resource or the setup, nobody failed: fix that and run it again.
5. With at least one candidate left, start one fresh `botsman-evaluator` ([role](../../../../.claude/agents/botsman-evaluator.md), model `models.reviewer`) with the path of `evaluation-pack.md` and nothing else. Do not tell it who wrote what or which one you like. It tries things with `regatta exec <TASK> <C> -- <command>`, which for a candidate that passed runs in the clean copy, with resources of its own. Save its JSON to a file and run `botsman regatta evaluate <TASK> --file <file>`. If the script refuses the JSON, send the reason back to the evaluator; do not edit the verdict, and never reuse one from an earlier run: each verdict names the commit it is about.

## Report and ask

Show the person the table of `report.md`, the reason for the recommendation, what is wrong with the ones that failed, and anything under "Worth knowing". Say what each number is, what it was before and whether the difference matters. Use only numbers from the report.

What a candidate did beyond the task is under "Done beyond the task". Mention it as it is, without a warning: sometimes the better way lies outside. The person decides.

Then ask which one to adopt, by name, or none: "C01, C02 or none?" A "yes" or "looks good" to your report is no choice. Ask again.

`NO_WINNER` and `TIE` are results. Do not start another run by yourself, and do not turn a tie into a winner. The person may choose any candidate that passed, not only the recommended one. A mix of two is new work: a changed plan, a new yes, its own checks.

## Adopt

Only when the person has named one candidate: `botsman regatta adopt <TASK> <C> --by "<name>" --words "<what they said>"`. The script refuses words that do not name it.

The script checks that the task branch and the plan are still the ones the run started from, prepares the commits in a separate copy, and moves the task branch in one step. If it was cut off, run the same command again: it looks at where the branch is and goes on, and never picks a commit twice. When a file of the person's is in the way, it stops and names it; nothing is overwritten. After a cut-off it may say that it kept a copy of a file: pass that on. When it stops with a reason, tell the person. Do not cherry-pick, reset or force anything yourself.

Then go on in [build.md](build.md) at **Review**, with these steps first:

1. Put the files of the hidden checks into the project as ordinary tests, and commit them.
2. Record evidence under each AC, from tests you or a `botsman-implementer` run now on the task branch. A result from the comparison is not evidence for `done`. Commit it with the ledger.
3. Architectural calls of the candidate are in the ledger as rulings. They become decisions before `done`, as always.
4. All review rounds of a build, counted from zero, with fresh reviewers. The evaluation is not a review round. Fixes go to a `botsman-implementer` on the task branch.
5. The final checks, `done` and the handoff under the usual [publishing rules](orchestration.md#publishing). Nothing in a Regatta pushes, merges or opens a pull request.

## When the session resets

`botsman regatta resume <TASK>` puts back missing worktrees, finishes what a cut-off command left undone and says what is next. Agents the script starts go on with `regatta run <TASK>`. Agents of the old session are gone unless your host says otherwise: start a lost one again with `begin … --again` (once), on its own worktree with the commits it has. The run lives on this machine only. The ledger, which is shared, has its start, its result and the choice.

## Limits to say out loud

- The fence of an agent is the one of its own program. botsman sets it up and tries it out in an empty folder; it does not build one. It keeps mistakes in, not an attack.
- An agent the script starts sees no submodules, and files in Git LFS only as pointers. When the task needs them, use agents of this session.
- An agent of this session has no fence of its own: it is told to stay in its worktree and not to push, and the permissions on this machine enforce it. The script refuses its test commands after the deadline or a cancel; whether the agent itself can be stopped depends on the host.
- For an agent of this session the files of the hidden checks are within reach, and only its role tells it not to look. Agents the script starts cannot open them.
- Everything runs on the subscriptions and keys of the person. The use is known only when a program reports it. Otherwise the report says so.

## Rationalizations

| Excuse | Reality |
|---|---|
| "The plan is committed, so it is approved" | A commit shows that a file was saved. Ask, and record the words. |
| "The baseline test fails, as it should" | For which reason? A missing database also fails. |
| "They have their own worktrees, so they are isolated" | They share the database, the cache and the ports until the config says otherwise. |
| "C02 is a little faster" | Only if the report calls it measurable, and only from the difference the plan names. |
| "The person liked the report, so they want C02" | They have not said C02. Ask. |
| "This idea was the slowest in the experiment" | Why? If nobody looked, nobody knows. |
| "The hidden check is the open one with other numbers" | Then it finds what the open one finds. Take another kind of trouble. |
| "C03 failed one test, but it is the best design" | It cannot win. The person can plan its idea as new work. |
| "The candidate was checked and compared, one review is enough" | The rounds of a build start now. |
