# bosun

A delivery skill for Claude Code. It keeps a project's whole scope as epics and tasks in the repository, moves each task through gates (discussion, plan, evidence), and builds tasks with agent pods: an implementer, independent reviewers and a verifier.

A bosun runs the deck crew of a ship: assigns the work, checks it and reports to the captain. Here the captain is you.

It has two halves:

- **The skill** (`skill/`, `agents/`): the instructions Claude follows for `/bosun next`, `take`, `build`, `done` and the rest.
- **The script** (`src/bosun.ts`): everything that can be computed, so the model never guesses it. Task states, the dependency graph, what to take next, ID allocation, format checks and the gates. One file, no dependencies.

Nothing in either half knows your project. Folders, ID formats, decision kinds, modules, wording rules and models come from `.bosun/config.json`.

## Requirements

- Node 22.18 or later (the script is TypeScript run by Node directly).
- git. A project with a remote on GitHub and the `gh` CLI gets more: open pull requests show who has which task.
- Claude Code, for the skill and the agent roles.

## Install into a project

From the root of your project:

```bash
node /path/to/bosun/src/bosun.ts init
```

Options: `--name "My project"` (default: the folder name), `--base develop` (default: the current branch), `--linear` (also add the Linear mirror workflow), `--update` (overwrite the script, the skill and the roles with this repository's versions).

`init` writes the following and never overwrites a file that exists:

| Path | What it is |
|---|---|
| `.bosun/config.json` | The settings. Read it once and fill in what your project has. |
| `tools/bosun/bosun.ts` | A copy of the script, so the project does not depend on this repository |
| `.claude/skills/bosun/` | The skill: `SKILL.md` and its references |
| `.claude/agents/bosun-*.md` | The agent roles: planner, specialist, implementer, reviewer, verifier |
| `docs/delivery/` | `README.md` (the process and the file formats), `_templates/`, `epics/`, `questions/` |
| `docs/decisions/<kind>/` | One folder per decision kind |
| `.gitignore` | Lines for the generated summaries and the working files |
| `.claude/settings.json` | A SessionStart hook: each session starts knowing the current task and what is ready |
| `CLAUDE.md` | A section with the rules every session must follow (appended once) |

Then:

```bash
node tools/bosun/bosun.ts check
```

and, in Claude Code, `/bosun discover` to find the epics.

## The process

```mermaid
flowchart LR
  DI["/bosun discuss E<br/>gray areas settled"] --> B["/bosun breakdown<br/>planners in parallel, staged, applied on a yes"]
  B --> N["/bosun next"]
  N --> T["/bosun take ID<br/>gate, decisions, branch, draft PR, plan"]
  T --> W["code by hand,<br/>or /bosun build ID"]
  W --> D["/bosun done ID<br/>evidence, gate, status done"]
  D --> R["PR reviewed and merged<br/>the merge closes the task"]
  R --> N
  R -. "last task of the epic" .-> V["/bosun verify E"]
```

- **Epics and tasks are files.** One folder per epic, one Markdown file per task, with a YAML header the script reads: what blocks it, which decisions it waits on, which modules it touches, what it produces and consumes.
- **A task stores only `todo`, `done` or `dropped`.** Blocked, ready, waiting on a decision, stale, in progress and in review are computed from the links, the branches and the pull requests.
- **Decisions are files too**, with numbered consequences that tasks cite (`ADR-006/C1`). Only a decided decision is a spec. A task that needs an open one waits, or builds with marked placeholders.
- **Every acceptance criterion has a trace and a verify method**, and at `done` an evidence line under it.
- **Four gates**: no breakdown before a discussion, no claim on a task that is not ready, no code before an approved plan that covers every criterion, no `done` without evidence.
- **The build loop**: an implementer works the plan test first, one commit per step, and keeps a ledger in the plan file. Fresh reviewers check the diff against a generated review pack, within the round limits in the config. Judgment calls become rulings; architectural ones become decisions before the task is done.

The full description, with the file formats, is in [`templates/docs/README.md`](templates/docs/README.md), which `init` copies into the project.

## Skill commands

| In Claude Code | Does |
|---|---|
| `/bosun discover` | Finds the epics in the requirements and the architecture |
| `/bosun discuss <EPIC>` | Settles the gray areas of an epic before it is broken down |
| `/bosun breakdown <EPIC…>` | Splits epics into tasks, one planner agent per epic, staged until you say yes |
| `/bosun next [area]` · `take <TASK>` · `done <TASK>` | The work loop |
| `/bosun build <TASK>` | Runs the implementer and the reviewers on an approved plan |
| `/bosun verify <EPIC>` | Checks a finished epic against its exit criteria |
| `/bosun decide <ID>` | Records or changes a decision and carries it to the tasks |
| `/bosun ask` · `answer <Q>` | Open questions |
| `/bosun standup` · `check` · `board` | Summaries and checks |

## Script commands

`node tools/bosun/bosun.ts` with no command lists them all. The main ones:

| Command | Use |
|---|---|
| `init` | Set bosun up in a project |
| `check [--coverage] [--staging [KEY]]` | Format, links, cycles, criteria rules, contracts, gates on started and finished tasks |
| `next [area]` · `show <TASK>` · `epic [EPIC]` | What to take, what a task needs, where an epic stands |
| `gate <breakdown\|take\|plan\|done> <ID>` | The gate before each step; exits 1 on a failure |
| `brief <TASK\|EPIC>` · `review-pack <TASK>` · `pr-body <TASK>` | The files agents read, and the pull request body |
| `ledger <TASK> [--add … \| --ruling … \| --promote Rn --to ID]` | The build ledger in the plan file |
| `conflicts [TASK]` · `affected <DECISION>` | Files shared with work in flight; tasks a decision touches |
| `next-id` · `reserve` · `stage-list` · `stage-apply` | IDs and staging for parallel breakdown |
| `standup [--since 24h]` · `generate` | The daily summary; local BOARD, ROADMAP, COVERAGE and decisions index |
| `config [key]` · `json` · `session-start` | Merged settings, computed states, the hook's output |
| `sync linear [--dry-run]` | The one-way mirror to Linear |

`BOSUN_NO_GH=1` skips reading pull requests from GitHub.

## Configuration

`.bosun/config.json`. A missing key means its default; `bosun config` prints the merged result. Lines starting with `//` are comments. Patterns are regular expressions without capturing groups. The full file with defaults is [`templates/config.json`](templates/config.json).

| Key | Default | Meaning |
|---|---|---|
| `project.name` | folder name | Shown at the start of each session |
| `paths.delivery` | `docs/delivery` | Epics, tasks, questions, templates |
| `paths.decisions` | `docs/decisions` | One subfolder per decision kind |
| `paths.architecture` | `docs/architecture` | The documents that task `refs` cite |
| `paths.criteria` | `docs/delivery/sources/criteria.tsv` | Optional list of requirement criteria (below) |
| `git.base`, `git.remote`, `git.branch_prefix` | `main`, `origin`, `task/` | A branch `task/<ID>-…` claims the task |
| `ids.task` | `[A-Z]+-\d+` | The shape of a task ID |
| `ids.question_prefix` | `Q` | Questions are `Q-001` |
| `ids.decision_epic` | empty | The epic that holds decision and spike tasks, if you keep one. It needs no discussion. |
| `decisions.kinds` | `{ "engineering": { "ids": ["ADR-\\d+"] } }` | Kinds of decisions: folder name → the ID patterns of that kind, and optionally `answered_by` for a kind the team does not decide itself |
| `decisions.new_prefix` | `ADR` | Prefix of a decision made during the work |
| `requirements.name` | `requirements` | What your requirements document is called in output (`PRD`, `spec`) |
| `requirements.criterion_id` | `\d+\.\d+` | The shape of a criterion ID |
| `requirements.traces` | `[]` | More trace forms your criteria may use, for example `spec §\d+` |
| `refs.file`, `refs.section_mark` | `\d\d`, `§` | The form of a task ref: `01 §4 Title` finds section 4 in the architecture file that starts with `01-` |
| `modules` | `[]` | Your module names. When set, `touches`, epic `modules` and decision `scope` must use them. |
| `scope.broad` | `[]` | Modules so wide that a decision scoped to them is only "also in scope", not a must |
| `vocab.kinds`, `vocab.areas`, `vocab.artifact_kinds`, `vocab.vague` | see the template | Task kinds, who can take a task, artifact kinds, words not allowed in criteria |
| `language.forbidden`, `language.preferred`, `language.title` | empty | Wording rules for copy, code and names. They go into every brief and review pack. |
| `gates.*` | all `true` | Turn a gate off |
| `plan_kinds` | `code, infra, test, ops` | Task kinds that need a plan |
| `breakdown.parallel` | `3` | Planner agents at once |
| `build.review_rounds`, `build.fix_attempts` | `3`, `2` | Limits of the build loop |
| `models.*` | `inherit` | Model per role: orchestrator, planner, specialist, implementer, reviewer, second_reviewer, verifier; plus `fallback` and `effort` |
| `session_start.enabled`, `session_start.github` | `true`, `false` | The hook, and whether it reads pull requests |
| `standup.since` | `24h` | Default window |
| `linear.*` | off | Team key, repo URL, label, state names, GitHub login → Linear email |

A project with product decisions that only the product owner can make, numbered `P1`, `P2`:

```json
"decisions": {
  "kinds": {
    "product": { "ids": ["P\\d+"], "answered_by": "product owner" },
    "engineering": { "ids": ["ADR-\\d+"] }
  },
  "new_prefix": "ADR"
}
```

### The criteria file

Optional. When it exists, `check` validates criterion IDs in traces, and `generate` writes a coverage report: which criteria no task proves. Tab-separated, one criterion per line, `#` for comments:

```
# group	part	group title	id	text
1	A	Orders	1.1	A customer can place an order
1	A	Orders	1.2	A customer can cancel an order
```

An epic lists the groups it delivers in `criteria_groups`; a task lists its criteria in `criteria`.

## Models

Each role's model is a config key. `inherit` means the model of the session that starts the agent. The role files in `.claude/agents/` also say `model: inherit`; put a model name there to pin a role.

## The Linear mirror

Optional. `init --linear` adds `.github/workflows/linear-sync.yml`. Set `linear.team` in the config and the repository secret `LINEAR_API_KEY`. The sync runs one way, repository → Linear: epics become projects, tasks become issues, computed states pick the column. It only touches issues with its own label. Agents never run it.

## Updating a project

```bash
node /path/to/bosun/src/bosun.ts init --update
```

overwrites `tools/bosun/bosun.ts`, the skill and the roles. The config, the docs, `CLAUDE.md` and your templates stay as they are.

## Development

```bash
npm test
```

The tests set bosun up in temporary projects and run the script end to end.

```
src/bosun.ts      the script
skill/            SKILL.md and references/
agents/           the five roles
templates/        config.json, docs/, CLAUDE.snippet.md, github/linear-sync.yml
test/             node:test
```
