# botsman

A backlog for teams that build with coding agents. It lives in your repository, and Claude Code or Codex works through it task by task.

## What it is

botsman is a skill for Claude Code and Codex, plus one script with no dependencies.

You describe what you want to build. botsman helps turn that into epics and tasks, stored as Markdown files next to your code. From then on anyone on the team can ask their agent "what's next?", take a task, have it planned, built and reviewed, and hand over a pull request.

## Why

Coding agents are good at one task in one session. A project is many tasks, several people and several weeks, and that is where things go wrong:

- **The plan lives in a chat.** The next session, or the next person, does not know what was decided or what is left.
- **Nobody knows what is safe to start.** Two people take the same thing, or someone builds on work that is not finished.
- **"Done" means the agent said so.** There is no record of what was checked.
- **The tracker drifts.** Statuses are typed by hand and stop matching the code within a week.

botsman answers each of these:

- **The plan is files in the repo.** Tasks, decisions and open questions are Markdown, versioned with the code. Every session starts by reading them.
- **It computes what is ready.** Each task says what it depends on. A task whose dependencies are merged is ready; a task someone has a branch for is taken. Nobody types a status.
- **Done needs evidence.** A task cannot be closed until every acceptance criterion has a test or a check written under it.
- **The work goes in a fixed order.** Agree on the unclear points, then split into tasks, then plan, then code, then review. A script enforces the order, in your session and in CI.

![The botsman board: progress by epic, what needs attention, and tasks in columns by state](docs/board.png)

*The board of a demo project. botsman writes it as a single HTML page; there is no server.*

## How you use it

You talk to your agent with `/botsman` commands (`$botsman` in Codex).

**Once, to get a plan:**

| You type | What happens |
|---|---|
| `/botsman intake` | It interviews you and writes a short requirements document. Skip it if you have one. |
| `/botsman discover` | It proposes the epics: the big pieces of the work |
| `/botsman discuss E01` | It asks you about everything unclear in an epic |
| `/botsman breakdown E01` | It writes the tasks of that epic, with their dependencies |

Nothing is saved until you say yes.

**Every day, to do the work:**

| You type | What happens |
|---|---|
| `/botsman next` | Shows which tasks are ready and which one unblocks the most |
| `/botsman take ORD-01` | Claims the task with a branch and a draft pull request, and writes a plan for you to approve |
| `/botsman build ORD-01` | An agent implements the plan, test first. Other agents, with no memory of the build, review it. |
| `/botsman done ORD-01` | Records the evidence and marks the pull request ready for review |

Merging the pull request closes the task, and the tasks that waited for it become ready.

**For a hard task with more than one good solution**, `/botsman regatta ORD-01` lets several agents build it from the same commit, without seeing each other. Every result goes through the same tests, you get a comparison, and you choose one or none. Then the review goes on as usual. The agents can be different ones: `botsman agents` shows what is installed on your computer, such as Claude Code and Codex, and proposes a mix of models. When nobody knows the way yet, `/botsman regatta ideas ORD-01` first collects ideas, each with a small experiment.

**For a bug or a small fix**, skip the planning: `/botsman add "Fix rounding of totals"`, then `take` and `done`.

## Install

You need Node 22.18 or later, git, and Claude Code or Codex.

From the root of your project:

```bash
npx botsman@latest init
```

For Codex:

```bash
npx botsman@latest init --agent codex
```

For a team that uses both:

```bash
npx botsman@latest init --agent both
```

This copies the skill and the script into your project. Commit them: everyone on the team, and CI, then use the same version with nothing to install. Open a new agent session and start with `/botsman intake`.

To take it out again: `node tools/botsman/botsman.mts uninstall`. Your plan stays.

## What it does not need

No server, no database, no account, no dependencies to install. The whole tool is one file you can read, and [SECURITY.md](SECURITY.md) lists exactly what it runs.

## Documentation

| | |
|---|---|
| [Install, update, remove](docs/install.md) | What `init` writes, Claude Code and Codex side by side, the plugin, CI |
| [Commands](docs/commands.md) | Every command |
| [Configuration](docs/configuration.md) | Settings, models, mirroring tasks to Linear or GitHub Issues |
| [How botsman works](docs/how-it-works.md) | The process in detail, and a comparison with GSD, Superpowers, Backlog.md and beads |
| [File formats](templates/docs/README.md) | Tasks, decisions, states, the definitions of Ready and Done |
| [Changelog](CHANGELOG.md) | What changed |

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
