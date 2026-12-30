# Commands

There are two sets. **Skill commands** are what you type to the agent; the agent follows the skill and calls the script. **Script commands** are what the script itself does; you can run them in a terminal or in CI without any agent.

In Codex, read `/botsman` as `$botsman`.

## Skill commands

| In Claude Code | Does |
|---|---|
| `/botsman intake` | Interviews you and writes the requirements, the criteria and a first architecture sketch, for a project that has none |
| `/botsman discover` | Finds the epics in the requirements and the architecture |
| `/botsman epic add <title>` | Adds one epic to a plan that exists |
| `/botsman discuss <EPIC>` | Settles the gray areas of an epic before it is broken down |
| `/botsman breakdown <EPIC…>` | Splits epics into tasks, one planner agent per epic, staged until you say yes |
| `/botsman add [EPIC] <title>` | Adds one task outside a breakdown: a bug, a chore, a follow-up |
| `/botsman next [area]` · `take <TASK> [--take-over]` · `done <TASK>` | The work loop |
| `/botsman build <TASK>` | Runs the implementer and the reviewers on an approved plan |
| `/botsman regatta <TASK> [--candidates N]` | Several agents build the same approved task from the same commit. Every result gets the same checks, and you choose one or none. |
| `/botsman regatta ideas <TASK>` | Before there is a plan: several agents look for a way to solve the task and try it out, and you get at most three ideas to choose from. |
| `/botsman regatta status` · `resume` · `adopt <TASK> <C>` · `cancel` · `clean` | Where a run stands, going on after an interruption, taking a candidate, stopping, removing worktrees |
| `/botsman verify <EPIC>` | Checks a finished epic against its exit criteria |
| `/botsman decide <ID>` | Records or changes a decision and carries it to the tasks |
| `/botsman ask` · `answer <Q>` | Open questions |
| `/botsman standup` · `inbox [who]` · `check` · `board` | Summaries, what waits on a person, checks, the board page |

## Script commands

`node tools/botsman/botsman.mts` with no command lists them all. The main ones:

| Command | Use |
|---|---|
| `init` | Set botsman up in a project |
| `check [--coverage] [--staging [KEY]]` | Format, links, cycles, criteria rules, contracts, gates on started and finished tasks |
| `next [area]` · `show <TASK>` · `epic [EPIC]` | What to take and which claims are idle (and, when nothing is ready, what is in the way and the command for it), what a task needs and its lane, where an epic stands |
| `intake [--scaffold] [--architecture]` | Where the project stands before its first epic: the requirements document and its empty sections, open points, criteria, modules, and the next step. `--scaffold` creates the documents from their templates. |
| `epic add "Title" [--prefix] [--depends-on] [--groups] [--modules]` | One new epic from the template, with the next free epic ID and its own task prefix |
| `criteria [add "Group" "Text"…]` | Lists the requirement criteria, or adds some to a group with the next free IDs |
| `add [EPIC] "Title" [--kind] [--area] [--size] [--touches] [--blocked-by]` | One new task from the template, with the next free ID |
| `gate <breakdown\|take\|plan\|done> <ID>` | The gate before each step; exits 1 on a failure. `gate take <TASK> --take-over` passes a task someone else holds. |
| `brief <TASK\|EPIC>` · `review-pack <TASK>` · `pr-body <TASK>` | The files agents read, and the pull request body |
| `approve <TASK> --by "<name>" --words "<what they said>"` | Records a person's yes to this version of the plan. A later change to the plan or the task text makes it out of date. |
| `ledger <TASK> [--add … \| --ruling … \| --promote Rn --to ID]` | The build ledger in the plan file |
| `conflicts [TASK]` · `affected <DECISION>` | Files shared with work in flight; tasks a decision touches |
| `next-id` · `reserve` · `stage-list` · `stage-apply` | IDs and staging for parallel breakdown |
| `standup [--since 24h]` · `generate` | The daily summary; local BOARD, ROADMAP, COVERAGE and decisions index |
| `board [--serve [--port N]]` · `inbox [who]` | The board as one HTML page (or served on this machine); what waits on a person |
| `evidence <EPIC\|TASK> [--run]` | The test files behind finished work; `--run` runs them again |
| `agents [--pick N]` · `agents check [NAME…]` · `agents accept <NAME> --by … --words …` | The coding agents on this computer: signed in, models, what their fence holds, and a line-up to propose. `check` tries the fence in an empty folder with a small model. `accept` records a person's yes to an agent that can reach more than its folder. |
| `regatta …` | The script's half of a Regatta (below) |
| `config [key]` · `json` · `session-start` | Merged settings, every task with its computed state as JSON, the hook's output |
| `sync linear [--dry-run]` · `sync github [--dry-run]` | The one-way mirrors to Linear and to GitHub Issues |

`BOTSMAN_NO_GH=1` skips reading pull requests from GitHub.

`check`, `next`, `show`, `epic`, `gate`, `conflicts`, `add`, `inbox`, `evidence`, `board`, `agents` and `regatta status` take `--json`. Every JSON output carries `"schema": 1`, the same number as `version` in the config; a change that breaks either one raises it.

## The steps of a Regatta

The skill calls these in order. `regatta status` always names the next one. `<C>` is a candidate, `C02`. When the task has more than one run on this machine, the run is named too, `r2/C02`, so that a late command of an earlier run reaches nobody.

| Command | Does |
|---|---|
| `regatta ideas <TASK> --with <line-up> [--problem FILE]` | Before a plan. Each agent gets the task, and the page you wrote about the problem, in a copy of the project of its own. It has config `regatta.ideas_timeout_s` to find a way and try its riskiest part. The results are in `.botsman/work/<TASK>/regatta/i1/ideas.md`. Cut off, it goes on when you run it again without `--with`, and `regatta cancel` ends it. |
| `regatta <TASK> [--candidates N] [--focus "…"]` | Checks the gates, the recorded yes and the shared resources; runs the checks on the baseline and compares them with what the plan expects; makes a worktree and a branch per candidate. `--focus` gives one candidate a direction and can be repeated. With `--with claude:opus,codex` the script starts these agents itself, one candidate each, and `--with last` takes those of last time. |
| `regatta run <TASK>` | Starts the agents of `--with`, at most `regatta.parallel` at once, stops each at its time and takes what it left as one commit. An agent that ends with an error and nothing done gets one more start. Cut off, it goes on when you run it again. |
| `regatta begin <TASK> <C> [--model M] [--again]` | Starts the clock of one candidate. `--again` restarts one whose agent was lost, once. Refused when the plan or the task changed since the start, or the task may no longer be worked on. |
| `regatta exec <TASK> <C> -- <command>` | Runs a command in the candidate's worktree, with its own database, port, cache and temp folder, until its time is over or it is settled or cancelled. For a candidate that passed the checks: in its clean copy, with the resources of the checks, as long as the run is open. |
| `regatta submit <TASK> <C> --commit SHA [--report FILE] [--usage "…"]` | Takes a result, with the report the agent wrote to the file its card names. `--usage` alone adds the use later. After its time is over, the newest commit made in time counts. `--timed-out` or `--failed "why"` settles a candidate without one. |
| `regatta verify <TASK>` | Checks every submitted commit in a clean copy, one after another, then takes the measurements |
| `regatta evaluate <TASK> --file FILE` | Records the evaluator's comparison and writes the report. It refuses a winner that did not pass, and a verdict about other commits than the ones of this run. |
| `regatta adopt <TASK> <C> --by "<name>" --words "…"` | The words have to name the candidate, by its number or by the name of its agent. Moves the task branch to the chosen commits in one step. It checks the plan, the task and the gates again, also when the commits were picked by hand, and stops when a file of yours is in the way. After an interruption, run it again: it never picks a commit twice. A file that git may have been writing at that moment is copied to `saved/` in the folder of the run before it is replaced. |
| `regatta status <TASK>` · `regatta resume <TASK>` · `regatta cancel <TASK>` | Where it stands; put back what is missing, finish what a cut-off command left undone and go on; stop and keep the results. `cancel` ends the command a candidate is running; while `verify` or a command of the evaluator runs, it asks you to wait for that or stop it first |
| `regatta clean <TASK> [--yes] [--force]` | Lists, then removes, worktrees and branches of finished runs. Work that is not committed is never removed; commits that were never submitted only with `--force`. |

A run is in `.botsman/work/<TASK>/regatta/r1/`: `manifest.json`, `report.md`, `evaluation.json`, `candidates/`, `logs/`, `worktrees/`, and for agents the script starts `copies/` and `agents/`. A round of ideas is in `i1/`. It is local and not committed. Its start, its result and the choice are in the plan's ledger.
