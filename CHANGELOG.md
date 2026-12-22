# Changelog

Versions follow semantic versioning. The format of the project files and of the `--json` output has its own number (`version` in `.botsman/config.json`, `schema` in JSON); a release that changes it says so here.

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
