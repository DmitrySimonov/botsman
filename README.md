# botsman

**A plan-ahead backlog for teams using Claude Code or Codex.** The whole scope lives in your repository as epics, tasks and decisions in Markdown. A script with no dependencies computes who is blocked, what is ready and what to take next. Each task passes gates on its way to done, and agents build it while fresh agents review it.

*Botsman* (боцман) is the Russian word for a ship's bosun, from the Dutch *bootsman*: the one who assigns the deck crew its work, checks it and reports to the captain. Here the crew is your agents, and the captain is you.

```bash
npx botsman@latest init
```

```text
$ node tools/botsman/botsman.mts next

Ready: 2 task(s). Best 2:
  ORD-01  Place an order  [code/backend]
         chain of 2 task(s) behind it · frees 2 task(s) right away · 2 task(s) downstream
  ORD-04  Fix rounding of totals  [code/backend/small]
         chain of 1 task(s) behind it

One step from ready:
  ORD-03  Show order history  — waits on ⛔ ORD-01
  ORD-05  Search past orders  — waits on ⚖️ ADR-002

Decisions and questions holding the most work:
  Q-001  How long is the refund window?  [question, ask client] — holds 1 task(s)
  ADR-002  Which search engine  [engineering, proposed] — holds 1 task(s)
```

## Why

Most planning tools for coding agents work one feature at a time, for one person. botsman is for the case where the work is laid out ahead and several people, each with their own Claude Code, take it task by task.

- **States are computed, never written.** A task file stores `todo`, `done` or `dropped`. Blocked, ready, in progress, in review, stale and idle come from the links between files, the branches and the pull requests. Nothing drifts, because nothing is typed in.
- **A branch is a claim.** `task/ORD-04-…` with a draft pull request means the task is taken. Nobody else gets it from `next`, and two plans that touch the same files are flagged before the code exists.
- **Gates with an exit code.** No breakdown before the open points of an epic are settled, no code before a plan that covers every acceptance criterion, no "done" without evidence under each one. They run in the session and in CI.
- **Small work stays small.** A task marked `size: small` skips the plan and the agent pod. A bug goes in with `/botsman add`.
- **Files and git, nothing else.** No server, no database, no daemon, no MCP server, no dependencies to install. The tool is one file you can read.

How it compares, as we read the other projects' documentation in December 2026 (corrections are welcome):

| | Backlog with dependencies | Where state lives | Claiming a task | Gates | Agent build and review |
|---|---|---|---|---|---|
| **botsman** | Epics and tasks, whole scope | Computed from files, branches and pull requests | Branch and draft pull request | Four, enforced by the script | Implementer, two or more fresh reviewers, epic verifier |
| GSD | Phases of one milestone | Written to state files | — | Verification step per phase | Yes, in waves |
| Superpowers | One plan at a time | Plan files | — | Skill discipline | Yes, per task |
| Backlog.md | Tasks with dependencies | Status stored in each file | Assignee field | Definition-of-Done check | — |
| beads | Dependency graph | A Dolt database | Atomic claim | — | — |

## Requirements

- Node 22.18 or later. The script is TypeScript that Node runs directly.
- git. With a GitHub remote and the `gh` CLI you also get who holds which task, from open pull requests.
- Claude Code or Codex, for the skill and the agent roles. The script itself works without either.

## Install

**With npm**, from the root of your project:

```bash
npx botsman@latest init
```

**As a Claude Code plugin**, if you prefer to be walked through it:

```text
/plugin marketplace add DmitrySimonov/botsman
/plugin install botsman@botsman
/botsman:setup
```

**For Codex**, or for a team that uses both agents:

```bash
npx botsman@latest init --agent codex
```

```bash
npx botsman@latest init --agent both
```

| | Claude Code | Codex |
|---|---|---|
| The skill | `.claude/skills/botsman/` | `.agents/skills/botsman/` |
| The agent roles | `.claude/agents/botsman-*.md` | `.codex/agents/botsman-*.toml` |
| The session-start hook | `.claude/settings.json` | `.codex/hooks.json` |
| The rules | `CLAUDE.md` | `AGENTS.md` |
| Calling a command | `/botsman next` | `$botsman next` |

The script, the config and the plan are the same files for both, so people on different agents share one backlog. In Codex the project must be trusted, and the hook runs only after you approve it once with `/hooks`. This page writes commands the Claude Code way; in Codex, read `/botsman` as `$botsman`. The Codex files are generated from the same templates and checked for format; they have had less real use than the Claude Code ones, so reports are welcome.

All of these do the same thing: they copy botsman **into the project**, to be committed with the code. That is deliberate. Everyone on the team, CI and cloud sessions get the same script and the same skill at the same version, with nothing to install per person. The plugin is only the installer and the updater.

Options of `init`: `--agent claude|codex|both` (default: the agents already set up in the project, else Claude Code), `--name "My project"` (default: the folder name), `--base develop` (default: the current branch), `--github` or `--linear` (add the workflow of a mirror), `--update` (below).

`init` writes the following and never overwrites a file that exists:

| Path | What it is |
|---|---|
| `.botsman/config.json` | The settings. Read it once and fill in what your project has. |
| `tools/botsman/botsman.mts` | The script |
| `.claude/skills/botsman/` | The skill: `SKILL.md` and its references |
| `.claude/agents/botsman-*.md` | The agent roles: planner, specialist, implementer, reviewer, verifier |
| `docs/delivery/` | `README.md` (the process and the file formats), `_templates/`, `epics/`, `questions/` |
| `docs/decisions/<kind>/` | One folder per decision kind |
| `.claude/settings.json` | One SessionStart hook: each session starts knowing the current task and what is ready |
| `CLAUDE.md` | One marked section with the rules every session follows |
| `.gitignore` | A marked block for the generated summaries and the working files |

What the hook and the script run, and what they never do, is in [SECURITY.md](SECURITY.md).

## The first ten minutes

1. `npx botsman@latest init`, then commit what it wrote.
2. Open a new Claude Code session in the project. If nothing is written down about what you are building, run `/botsman intake`: it interviews you, writes a short requirements document and numbered criteria, and for a new project sketches the architecture. Then `/botsman discover` reads the requirements and the design documents, proposes the epics and writes them on your yes.
3. `/botsman discuss E01`, then `/botsman breakdown E01`: the open points of the epic are settled with you, and a planner agent writes its tasks for your approval.
4. `/botsman next` shows what is ready. `/botsman take ORD-01` claims a task and writes its plan. `/botsman build ORD-01` builds it. `/botsman done ORD-01` checks the evidence and hands the pull request over.
5. `node tools/botsman/botsman.mts board` writes the board as one HTML page.

For a single bug, skip all of that: `/botsman add "Fix rounding of totals"`, then `take` and `done`.

## The process

```mermaid
flowchart LR
  DI["/botsman discuss E<br/>gray areas settled"] --> B["/botsman breakdown<br/>planners in parallel, staged, applied on a yes"]
  B --> N["/botsman next"]
  N --> T["/botsman take ID<br/>gate, decisions, branch, draft PR, plan"]
  T --> W["code by hand,<br/>or /botsman build ID"]
  W --> D["/botsman done ID<br/>evidence, gate, status done"]
  D --> R["PR reviewed and merged<br/>the merge closes the task"]
  R --> N
  R -. "last task of the epic" .-> V["/botsman verify E"]
```

- **Epics and tasks are files.** One folder per epic, one Markdown file per task, with a YAML header the script reads: what blocks it, which decisions it waits on, which modules it touches, what it produces and consumes.
- **A task stores only `todo`, `done` or `dropped`.** Blocked, ready, waiting on a decision, stale, in progress and in review are computed from the links, the branches and the pull requests.
- **Decisions are files too**, with numbered consequences that tasks cite (`ADR-006/C1`). Only a decided decision is a spec. A task that needs an open one waits, or builds with marked placeholders.
- **Every acceptance criterion has a trace and a verify method**, and at `done` an evidence line under it.
- **Four gates**: no breakdown before a discussion, no claim on a task that is not ready, no code before an approved plan that covers every criterion, no `done` without evidence.
- **A short lane for small work.** A task with `size: small` skips the plan and the agent pod and gets one review round; the evidence gate stays. `/botsman add` puts a bug or a chore into a backlog epic without a breakdown.
- **A board without a server.** `botsman board` writes one HTML page: tasks in columns by computed state, filters, and an inbox of what waits on which person. `botsman inbox` prints the same list in the terminal.
- **Claims do not rot.** A claim with no activity for a week shows up as idle in `next` and `standup`, and can be taken over on the same branch once its holder agrees.
- **The build loop**: an implementer works the plan test first, one commit per step, and keeps a ledger in the plan file. Fresh reviewers check the diff against a generated review pack, within the round limits in the config. Judgment calls become rulings; architectural ones become decisions before the task is done.

The full description, with the file formats, is in [`templates/docs/README.md`](templates/docs/README.md), which `init` copies into the project.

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

## Configuration

`.botsman/config.json`. A missing key means its default; `botsman config` prints the merged result. Lines starting with `//` are comments. Patterns are regular expressions without capturing groups. The full file with defaults is [`templates/config.json`](templates/config.json).

| Key | Default | Meaning |
|---|---|---|
| `version` | `1` | The format of the project's files. A script that only knows an older format refuses to run and asks for `init --update`. |
| `project.name` | folder name | Shown at the start of each session |
| `paths.delivery` | `docs/delivery` | Epics, tasks, questions, templates |
| `paths.decisions` | `docs/decisions` | One subfolder per decision kind |
| `paths.architecture` | `docs/architecture` | The documents that task `refs` cite |
| `paths.criteria` | `docs/delivery/sources/criteria.tsv` | Optional list of requirement criteria (below) |
| `paths.requirements` | `docs/delivery/sources/requirements.md` | Optional. The requirements document `/botsman intake` writes |
| `git.base`, `git.remote`, `git.branch_prefix` | `main`, `origin`, `task/` | A branch `task/<ID>-…` claims the task |
| `ids.task` | `[A-Z]+-\d+` | The shape of a task ID |
| `ids.question_prefix` | `Q` | Questions are `Q-001` |
| `ids.decision_epic` | empty | The epic that holds decision and spike tasks, if you keep one. It needs no discussion. |
| `ids.backlog_epic` | empty | The epic that holds one-off tasks added with `botsman add`. It needs no discussion, and its tasks need no `refs`. |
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
| `build.review_rounds`, `build.fix_attempts`, `build.min_reviews` | `3`, `2`, `2` | Limits of the build loop, and the review rounds a build needs |
| `build.mode` | `pod` | Who implements in `/botsman build`: `pod` (an implementer agent) or `inline` (the main session). Reviews are always fresh agents. |
| `verify.test_command`, `verify.timeout_s` | empty, `600` | How `evidence --run` runs one test file again, with `{file}`: `"npm test -- {file}"` |
| `github.issues`, `github.label`, `github.epic_prefix`, `github.state_prefix` | `false`, `botsman`, `epic:`, `state:` | The GitHub Issues mirror |
| `small.plan`, `small.min_reviews`, `small.max_ac` | `false`, `1`, `3` | The short lane for `size: small` tasks: whether they need a plan, their review rounds, and the most AC one may have |
| `claims.stale_days` | `7` | Days without a commit or pull request activity after which a claim is idle. `0` turns it off. |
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

## The GitHub Issues mirror

Optional. `init --github` adds `.github/workflows/github-sync.yml`; set `"github": { "issues": true }` in the config. It needs no secret: the workflow's own token is enough. One issue per task, an `epic:` label and a `state:` label, closed when the task is done or dropped. It runs one way, repository → issues, and only touches issues that carry its label and its marker. Agents never run it.

## Updating a project

```bash
npx botsman@latest init --update
```

or `/botsman:setup` with the plugin. It overwrites `tools/botsman/botsman.mts`, the skill and the roles. The config, the docs, `CLAUDE.md` and your templates stay as they are. `node tools/botsman/botsman.mts version` prints what a project has; [CHANGELOG.md](CHANGELOG.md) says what changed.

## Removing it

```bash
node tools/botsman/botsman.mts uninstall
```

lists what it would remove: the script, the skill, the roles, the hook, the section in `CLAUDE.md`, the lines in `.gitignore`, the mirror workflows. Add `--yes` to remove them. Your plan (`docs/delivery/`, `docs/decisions/`) and your config stay, because they are your work and plain Markdown.

## Checking the plan in CI

The gates are a script, so CI can hold the base branch to them:

```yaml
- uses: actions/setup-node@v4
  with:
    node-version: 22
- run: node tools/botsman/botsman.mts check
  env:
    BOTSMAN_NO_GH: "1"
```

`check` exits 1 when a link is broken, a task marked done has no evidence, or the graph has a cycle.

## Development

```bash
npm test
```

The tests set botsman up in temporary projects and run the script end to end. `npm run build` writes `dist/botsman.mjs`, the plain JavaScript entry of the npm package (Node does not run TypeScript from inside `node_modules`).

```
src/botsman.mts      the script
templates/           what init copies: skill/, agents/, docs/, config.json, rules.snippet.md, github/
skills/setup/        the plugin's own skill, /botsman:setup
.claude-plugin/      the plugin and marketplace manifests
scripts/build.mjs    the build
test/                node:test
```

## License

[MIT](LICENSE)
