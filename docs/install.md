# Install, update, remove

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
| `.claude/agents/botsman-*.md` | The agent roles: planner, specialist, implementer, reviewer, verifier, and candidate and evaluator for a Regatta |
| `docs/delivery/` | `README.md` (the process and the file formats), `_templates/`, `epics/`, `questions/` |
| `docs/decisions/<kind>/` | One folder per decision kind |
| `.claude/settings.json` | One SessionStart hook: each session starts knowing the current task and what is ready |
| `CLAUDE.md` | One marked section with the rules every session follows |
| `.gitignore` | A marked block for the generated summaries and the working files |

What the hook and the script run, and what they never do, is in [SECURITY.md](../SECURITY.md).

## Updating a project

```bash
npx botsman@latest init --update
```

or `/botsman:setup` with the plugin. It overwrites `tools/botsman/botsman.mts`, the skill and the roles. The config, the docs, `CLAUDE.md` and your templates stay as they are. `node tools/botsman/botsman.mts version` prints what a project has; [CHANGELOG.md](../CHANGELOG.md) says what changed.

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
