# botsman

**A backlog your coding agents work through, kept in your repository.**

You lay the work out ahead as epics and tasks. botsman tells everyone on the team — each with their own Claude Code or Codex — what is ready, who holds what and what is blocked, and takes each task through a plan, a build and a review.

```bash
npx botsman@latest init
```

![The botsman board: progress by epic, what needs attention, and tasks in columns by computed state](docs/board.png)

*The board of a demo project, written by `botsman board` as one HTML page. The columns are computed from the task files and the branches.*

## What it looks like

Ask the agent what to take next with `/botsman next`. It runs the script, which prints:

```text
$ node tools/botsman/botsman.mts next

In flight (local branches): nothing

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

Then work the task:

| You type | What happens |
|---|---|
| `/botsman take ORD-01` | The task is claimed with a branch and a draft pull request, and a plan is written for your approval |
| `/botsman build ORD-01` | An agent implements the plan test first; fresh agents review the result |
| `/botsman done ORD-01` | Evidence goes under every acceptance criterion; the pull request is ready for review |

Merging the pull request closes the task, and whatever it was blocking becomes ready.

## How it works

- **The plan is Markdown in your repo.** One file per task, decision and open question, linked to each other. No server, no database, nothing to host.
- **Nobody types a status.** A task file says only `todo` or `done`. Blocked, ready, in progress and in review are computed from the links, the branches and the pull requests, so the board cannot drift from reality.
- **A branch is a claim.** Once someone takes a task, nobody else is offered it. A claim with no activity for a week is flagged.
- **Four gates keep the order.** No task breakdown before the open points are settled, no code before an approved plan, no "done" without evidence. They are a script with an exit code, so they also run in CI.
- **Small work stays small.** A bug goes in with `/botsman add` and skips the plan.

```mermaid
flowchart LR
  I["intake<br/>requirements"] --> E["discover<br/>epics"]
  E --> B["breakdown<br/>tasks"]
  B --> N["next"]
  N --> T["take<br/>plan"]
  T --> W["build<br/>code + review"]
  W --> D["done<br/>evidence"]
  D --> N
```

More in [How botsman works](docs/how-it-works.md), including a comparison with GSD, Superpowers, Backlog.md and beads.

## Start

You need Node 22.18 or later, git, and Claude Code or Codex.

1. **Install** from the root of your project, then commit what it wrote:

   ```bash
   npx botsman@latest init
   ```

   For Codex add `--agent codex`; for a team on both, `--agent both`.

2. **Describe the work.** Open a new agent session and run `/botsman intake`. It interviews you and writes a short requirements document. Skip it if you already have one.

3. **Get the plan.** `/botsman discover` proposes the epics. `/botsman discuss E01` settles what is unclear, and `/botsman breakdown E01` writes the tasks. Nothing is saved without your yes.

4. **Work.** `/botsman next`, `take`, `build`, `done`.

To see the whole plan as a board, run `node tools/botsman/botsman.mts board` and open the page it writes.

In Codex, commands are written `$botsman next` instead of `/botsman next`.

## Documentation

| | |
|---|---|
| [Install, update, remove](docs/install.md) | What `init` writes, Claude Code and Codex side by side, the plugin, CI |
| [Commands](docs/commands.md) | Every skill command and every script command |
| [Configuration](docs/configuration.md) | `.botsman/config.json`, models, the Linear and GitHub Issues mirrors |
| [How botsman works](docs/how-it-works.md) | The process, the build loop, the comparison |
| [The process in full](templates/docs/README.md) | File formats, states, definitions of Ready and Done. `init` copies it into your project. |
| [Security](SECURITY.md) | Exactly what the hook and the script run |
| [Changelog](CHANGELOG.md) | What changed |

## The name

*Botsman* (боцман) is the Russian word for a ship's bosun, from the Dutch *bootsman*: the one who assigns the deck crew its work, checks it and reports to the captain. Here the crew is your agents, and the captain is you.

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
