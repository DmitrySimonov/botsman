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
| `next [area]` · `show <TASK>` · `epic [EPIC]` | What to take and which claims are idle, what a task needs and its lane, where an epic stands |
| `intake [--scaffold] [--architecture]` | Where the project stands before its first epic: the requirements document and its empty sections, open points, criteria, modules, and the next step. `--scaffold` creates the documents from their templates. |
| `epic add "Title" [--prefix] [--depends-on] [--groups] [--modules]` | One new epic from the template, with the next free epic ID and its own task prefix |
| `criteria [add "Group" "Text"…]` | Lists the requirement criteria, or adds some to a group with the next free IDs |
| `add [EPIC] "Title" [--kind] [--area] [--size] [--touches] [--blocked-by]` | One new task from the template, with the next free ID |
| `gate <breakdown\|take\|plan\|done> <ID>` | The gate before each step; exits 1 on a failure. `gate take <TASK> --take-over` passes a task someone else holds. |
| `brief <TASK\|EPIC>` · `review-pack <TASK>` · `pr-body <TASK>` | The files agents read, and the pull request body |
| `ledger <TASK> [--add … \| --ruling … \| --promote Rn --to ID]` | The build ledger in the plan file |
| `conflicts [TASK]` · `affected <DECISION>` | Files shared with work in flight; tasks a decision touches |
| `next-id` · `reserve` · `stage-list` · `stage-apply` | IDs and staging for parallel breakdown |
| `standup [--since 24h]` · `generate` | The daily summary; local BOARD, ROADMAP, COVERAGE and decisions index |
| `board [--serve [--port N]]` · `inbox [who]` | The board as one HTML page (or served on this machine); what waits on a person |
| `evidence <EPIC\|TASK> [--run]` | The test files behind finished work; `--run` runs them again |
| `config [key]` · `json` · `session-start` | Merged settings, every task with its computed state as JSON, the hook's output |
| `sync linear [--dry-run]` · `sync github [--dry-run]` | The one-way mirrors to Linear and to GitHub Issues |

`BOTSMAN_NO_GH=1` skips reading pull requests from GitHub.

`check`, `next`, `show`, `epic`, `gate`, `conflicts`, `add`, `inbox`, `evidence` and `board` take `--json`. Every JSON output carries `"schema": 1`, the same number as `version` in the config; a change that breaks either one raises it.
