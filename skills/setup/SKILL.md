---
name: setup
description: Set up, update or remove botsman in the current project. Use when the person asks to install botsman, update it, check which version a project has, or take it out.
---

# botsman setup

botsman lives inside each project, committed with the code: the script in `tools/botsman/`, the skill in `.claude/skills/botsman/`, the agent roles in `.claude/agents/`. That keeps the skill and the script on the same version for everyone on the team, in CI and in cloud sessions. This plugin only puts those files there and keeps them current.

The package this plugin came from is at `${CLAUDE_PLUGIN_ROOT}`. Below, `PKG` stands for `node "${CLAUDE_PLUGIN_ROOT}/src/botsman.mts"`.

## Before anything

Run `node --version`. botsman needs Node 22.18 or later. With an older Node, say so and stop.

## Set up (no `.botsman/config.json` in the project)

1. Tell the person what will be written, and that existing files are never overwritten:
   - `.botsman/config.json`, `tools/botsman/botsman.mts`
   - `.claude/skills/botsman/`, `.claude/agents/botsman-*.md`
   - `docs/delivery/` and `docs/decisions/` (the process README, templates, empty folders)
   - a SessionStart hook in `.claude/settings.json`, a marked section in `CLAUDE.md`, a few lines in `.gitignore`
2. Ask which base branch tasks merge into, if it is not the current branch. Ask whether they want the GitHub Issues mirror (`--github`) or the Linear mirror (`--linear`); the default is neither.
3. On a yes, from the project root: `PKG init [--name "<name>"] [--base <branch>] [--github] [--linear]`.
4. Run `node tools/botsman/botsman.mts check` and show the result.
5. Say what comes next: read `.botsman/config.json` (modules, decision kinds, models); start a new session so the project skill loads; then `/botsman discover`. Suggest committing the new files so the team gets them.

## Update (the project already has botsman)

1. Compare `node tools/botsman/botsman.mts version` with `PKG version`. When they match, say so and stop.
2. Tell the person that an update overwrites the script, the skill and the roles, and keeps the config, the docs, `CLAUDE.md` and their templates. Local edits to the skill or the roles would be lost: check `git status` and `git diff` for those paths first and show any.
3. On a yes: `PKG init --update`, then `node tools/botsman/botsman.mts check`. Summarize what changed from `${CLAUDE_PLUGIN_ROOT}/CHANGELOG.md`.

If the plugin itself is behind, the person updates it with `claude plugin update botsman@botsman`.

## Remove

`node tools/botsman/botsman.mts uninstall` lists what it would remove. Show the list. Only on a yes, run it with `--yes`. It keeps the plan (`docs/delivery/`, `docs/decisions/`) and the config, because those are the team's work.
