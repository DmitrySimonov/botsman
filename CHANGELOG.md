# Changelog

Versions follow semantic versioning. The format of the project files and of the `--json` output has its own number (`version` in `.botsman/config.json`, `schema` in JSON); a release that changes it says so here.

## Unreleased

### Added
- **No dead ends.** When nothing is ready, `next` ends with "What to do now": what is in the way (no epics, an epic without a discussion or tasks, an open decision or question, work in review) and the command for it. In `--json` it is `way_on`. The session start names the first of these steps.
- An unknown epic or task, and `epic` in a project without epics, say what exists or what to run first.
- **The same step labels on every run.** Where the app shows a list of steps, `build`, `take`, `done` and `regatta` use fixed labels from the skill, in the language of the person.

### Changed
- `gate breakdown` fails when the goal, the scope or the exit criteria of an epic without tasks still have the text of the template or are empty. It warns when the project has no requirement criteria.

## 0.3.0 · 2026-12-28

### Added
- **`/botsman regatta`**: several agents build the same approved task from the same commit, the script checks every result the same way, an evaluator compares the ones that pass, and you choose one or none. It replaces the implement step of a build; the gates, the review rounds and `done` stay the same. Optional, and nothing changes for tasks that do not use it.
  - Shared tests say what they do on the baseline: fail for a named reason (new behaviour, a bug) or pass (a refactoring).
  - Databases, caches, ports and the environment of the checks are separated, not only the files. A run does not start until config `regatta.resources` says what the checks share.
  - `regatta adopt` can be interrupted at any point and run again without losing work or picking a commit twice.
  - Nothing carries over by accident: commands, verdicts and ledger entries belong to one run and its commits, and the plan, the task, the recorded yes and the gates are checked again before a candidate starts and before one is adopted.
  - The script can start the agents itself, and mix them: `botsman agents` finds the coding agents on your computer (Claude Code and Codex, and others with a record in config `regatta.programs`), checks in an empty folder that they stay inside, and proposes a line-up. `regatta <TASK> --with claude:opus,codex` and `regatta run` do the rest. Only agents on the project's list get its code.
  - `regatta ideas`: before there is a plan, several agents look for a way to solve the task and try it out.
  - Hidden checks, a comparison of old and new answers (`Compare`), a metric that says from which difference it matters, and promises (`Fixed`) that name what holds them.
  - A choice counts only when its words name one candidate.
  - Two agent roles, `botsman-candidate` and `botsman-evaluator`, and the config section `regatta`.
- **`approve`**: records a person's yes to one version of a plan, in the ledger. `gate plan` names it, and warns when the plan or the task text changed since. A plan without a recorded yes passes the gate as before.

### Changed
- `uninstall` refuses while Regatta worktrees exist.

### Fixed
- In Codex projects, the links from the orchestration guide to the agent roles pointed to files that do not exist.

To get it in a project: `npx botsman@latest init --update`. The config format is the same; missing keys take their defaults.

## 0.2.0 · 2026-12-22

The first public release, under the name **botsman** (the project was called bosun before).

### Added
- **A short lane.** A task with `size: small` skips the plan and the agent pod and needs one review round. The evidence gate stays.
- **`/botsman intake`**: for a project with nothing written down. An interview, a requirements document, numbered criteria (`botsman criteria add`) and, for a new project, an architecture sketch. `botsman intake` reports what is missing and the next step.
- **`epic add`**: one more epic in a plan that exists, with the next free ID. **`breakdown <EPIC> --more`** adds tasks to an epic that already has some, leaving the existing ones as they are.
- **`add`**: one task outside a breakdown, with the next free ID. A backlog epic (`ids.backlog_epic`) takes bugs and chores without a discussion.
- **Idle claims and take-over.** A claim with no activity for `claims.stale_days` is listed by `next`, `standup` and the session start; `gate take <TASK> --take-over` passes a task someone else holds.
- **`board`**: the plan as one HTML page, or served on this machine: progress by epic, what needs attention and why, tasks in columns by computed state. **`inbox`**: what waits on which person.
- **`evidence`**: the test files behind finished work, and `--run` to run them again. Epic verification uses it as a regression check.
- **`sync github`**: a one-way mirror to GitHub Issues through `gh`.
- **Inline builds** (`build.mode: inline`): the main session implements, fresh agents review.
- **`--json`** on the read commands, with a `schema` number; `version` in the config.
- **`uninstall`** and **`version`**.
- IDs taken on unmerged task branches are counted, so two people never get the same one.
- **Codex support**: `init --agent codex` (or `both`) installs the skill to `.agents/skills/`, the roles to `.codex/agents/` as TOML, the hook to `.codex/hooks.json` and the rules to `AGENTS.md`.
- An npm package (`npx botsman init`) and a Claude Code plugin with a `/botsman:setup` skill.

### Changed
- `discover` no longer assumes a particular set of architecture documents, and has a path for a project with code and few documents.
- `botsman json` prints `{ schema, tasks, epics }` instead of an object keyed by task ID.
- In the repository, the skill and the roles moved to `templates/skill/` and `templates/agents/`.

### Renamed from bosun
A project set up with the earlier name moves over by hand: rename `.bosun/` to `.botsman/`, delete `tools/bosun/`, `.claude/skills/bosun/` and `.claude/agents/bosun-*.md`, remove the old SessionStart hook from `.claude/settings.json` and the old section from `CLAUDE.md`, then run `npx botsman@latest init`. Task branches, task files and decisions need no change.
