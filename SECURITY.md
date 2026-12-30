# Security

botsman puts a script, a skill and a hook into your repository. This page says exactly what they do, so you can check it against the code before you run it. The whole tool is one file, [`src/botsman.mts`](src/botsman.mts), with no dependencies.

## What runs, and when

| What | When | What it does |
|---|---|---|
| The SessionStart hook | Each time a Claude Code or Codex session starts in the project | Runs `node tools/botsman/botsman.mts session-start`. It reads the plan files and local git branches and prints a few lines of context. It writes nothing and, by default, makes no network call (`session_start.github` is `false`). |
| The script, called by the skill or by you | On a command | Reads and writes files inside the project, and runs `git`. Commands that show work in flight also run `gh` to list pull requests, unless `BOTSMAN_NO_GH=1` is set. |
| `sync linear` | Only when you or your CI run it | Calls `https://api.linear.app/graphql` with the key in `LINEAR_API_KEY`. This is the only place the script opens a network connection itself. |
| `sync github` | Only when you or your CI run it | Creates and edits issues through `gh`, in the repository `gh` is pointed at. |
| `evidence --run` | Only when you or the epic verifier run it | Runs the shell command you put in `verify.test_command` of `.botsman/config.json`, once per test file. Treat that config key like a script in `package.json`: review changes to it. |
| `regatta` (`start`, `begin`, `exec`, `verify`) | Only when you or the skill run it | Runs the commands in `verify.test_command` and in `regatta` of `.botsman/config.json` (`setup`, `checks`, `up` and `down` of resources) and in the `## Regatta` section of the plan. They get a reduced environment: a few basics, and only the variables you name. This is separation, not a sandbox: the commands and the agents run as you. |
| `agents`, `regatta run`, `regatta ideas` | Only when you or the skill run them | Look for coding agents on your computer (`claude`, `codex`, `cursor-agent`, and the programs in config `regatta.programs`), ask them for their version, models and sign-in state, and start those you named, with their own sign-in. They send the code of the project to their company, as they always do; only agents in config `regatta.agents` are started on it, or, while that list is empty, the ones botsman is set up for in this project. `agents` alone starts no agent and sends no code. |
| `regatta` (`start`, `adopt`, `clean`) | The same | Creates worktrees under `.botsman/work/` and local `regatta/…` branches. `adopt` moves the task branch forward, never back, and needs a person's recorded choice. `clean` removes worktrees and branches after listing them. None of them pushes. |
| `board --serve` | Only when you run it | Serves one page on `127.0.0.1`. It does not listen on other interfaces. |

## What it never does

- No telemetry, no analytics, no update check, no download of code at run time.
- No dependencies to install, so no install scripts and no supply chain beyond Node, `git` and `gh`.
- It does not read files outside the project, except through `git` and `gh`, and the list of files your git ignores everywhere. To close your home folder for an agent it starts, it lists the names in it, and it asks the system which processes still work in the folder of an agent that has ended. While a Regatta command runs, its temp folder is in your system's temp folder, and is removed afterwards. When the script itself is killed, that folder stays until your system clears its temp folder; the one of an agent goes when its run goes on or is cancelled. Small notes in `/tmp/botsman-<user id>/`, a folder only you can read, say which ports and which exclusive resources an open run has taken; to see whether that still holds, the script reads the manifest of that run, also in another checkout.
- It does not store credentials, and it does not read those of the coding agents it starts. `LINEAR_API_KEY` is read from the environment or from `.env`, and is never written anywhere.

## What it writes into a project

`init` lists every file it creates and never overwrites one that exists. It adds one hook entry to `.claude/settings.json` (for Codex: `.codex/hooks.json`), one marked section to `CLAUDE.md` (for Codex: `AGENTS.md`) and one marked block to `.gitignore`. `botsman uninstall` shows what it would remove and removes it with `--yes`; it leaves your plan and your config. It refuses while Regatta worktrees exist, because they may hold work that is nowhere else.

## Agents

The skill tells agents never to run a mirror, never to merge, and to publish (push, open or change a pull request) only on an explicit request. Regatta candidates are told to stay in their worktree, not to publish and not to use production services. These are instructions, not enforcement: keep your usual Claude Code permission settings.

Agents the script starts itself (`regatta run`, `regatta ideas`) run without questions, inside the sandbox of their own program: Claude Code with its sandbox and closed file tools, Codex with a permission profile. Both are set up to write only in a copy of the project, to see neither your home folder (except language tools and package caches) nor other candidates, and to reach no internet. A check in an empty folder tests that for each version of a program before it is used, and an agent that gets out, or reaches the internet, takes part only after your recorded yes. This stops mistakes. It is not a wall against an attacker, and a program of your own in `regatta.programs` is only as closed as you start it. They get a reduced environment: a few basics, the variables their program needs for its sign-in, and the ones you name in `regatta.pass_env` and in `pass_env` of a program. The values of those you name are blanked in logs and reports. Never name a production credential there.

What an agent leaves is read as plain files. The script makes the commit with a git folder of its own that has no settings, so no hook, filter or helper runs, neither one an agent put into its copy nor one of yours. When an agent ends, is stopped or runs out of time, the processes it started are ended too, as far as they can be recognised: by their parent, their group, or the folder they work in. A program that hides all three stays.

## Reporting a problem

Open a private security advisory on the GitHub repository (Security → Report a vulnerability). Please do not open a public issue for something exploitable.
