# Configuration

`.botsman/config.json`. A missing key means its default; `botsman config` prints the merged result. Lines starting with `//` are comments. Patterns are regular expressions without capturing groups. The full file with defaults is [`templates/config.json`](../templates/config.json).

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
| `regatta.enabled` | `true` | Turns `/botsman regatta` off for the project. It never runs unless someone asks for it. |
| `regatta.candidates`, `regatta.parallel`, `regatta.max_candidates` | `3`, `2`, `5` | How many candidates, how many at once, and the most a run may have |
| `regatta.timeout_s`, `regatta.ideas_timeout_s` | `1800`, `1200` | The time of one candidate, and of one agent that looks for ideas |
| `regatta.agents` | `[]` | The coding agents that may get the code of this project, such as `["claude", "codex"]`. Empty means those botsman is set up for. |
| `regatta.programs` | `{}` | Other coding agents (below) |
| `regatta.agents_read` | `[]` | Folders outside the project that these agents may read, such as a package cache in an unusual place. A folder that contains the project is refused |
| `regatta.resources` | `null` | What the checks share besides files (below). A Regatta does not start until this is set; `[]` says nothing is shared. |
| `regatta.setup` | empty | Run in every new worktree, for example `npm ci`. Without it, Node finds the packages of the checkout around the worktree. |
| `regatta.checks`, `regatta.check_timeout_s` | `{}`, `600` | Checks every candidate has to pass, name → command (`"lint": "npm run lint"`), and the limit for one command. A plan can add checks and cannot replace one of these. |
| `regatta.protected` | `[]` | More files a candidate must not change: lint, type and test settings, benchmark data. Exact files or folders that are in git; patterns do not work, and the start refuses a path that would protect nothing. Always protected: the plan, the tasks, the decisions, the shared tests, `.botsman/`, the skill, the workflows, tests and test helpers that exist already (unless the plan names the file in `files`), and in a `package.json` the existing `scripts` and new ones npm runs by itself (`pre…`, `post…`, `prepare`), also in a package the candidate adds. |
| `regatta.samples` | `5` | The most runs of the metric per candidate, after one that does not count. It stops after three when more would change nothing. |
| `regatta.env`, `regatta.pass_env` | `{}`, `[]` | Fixed variables for the checks, and names of variables they may read from your shell |
| `regatta.port_base` | `41000` | Where the ports of `{port}` begin. Each open run on a machine takes the next block of 100 that no other open run has, whatever their `port_base`. |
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

## The criteria file

Optional. When it exists, `check` validates criterion IDs in traces, and `generate` writes a coverage report: which criteria no task proves. Tab-separated, one criterion per line, `#` for comments:

```
# group	part	group title	id	text
1	A	Orders	1.1	A customer can place an order
1	A	Orders	1.2	A customer can cancel an order
```

An epic lists the groups it delivers in `criteria_groups`; a task lists its criteria in `criteria`.

## Models

Each role's model is a config key. `inherit` means the model of the session that starts the agent. The role files in `.claude/agents/` also say `model: inherit`; put a model name there to pin a role.

## What the checks of a Regatta share

A worktree gives each candidate its own files. The database, the cache, the ports and the environment are still the same ones, so one candidate could break or help another. `regatta.resources` names them:

```json
"regatta": {
  "setup": "npm ci",
  "checks": { "lint": "npm run lint", "types": "npm run typecheck" },
  "resources": [
    { "name": "database", "env": { "DATABASE_URL": "postgres://localhost/shop_{lane}" },
      "up": "createdb shop_{lane}", "down": "dropdb --if-exists shop_{lane}" },
    { "name": "web server", "env": { "PORT": "{port}", "ADMIN_PORT": "{port+1}" } },
    { "name": "payment sandbox", "exclusive": true, "up": "npm run sandbox:reset" }
  ]
}
```

- `{lane}` is a name for one candidate or for the checks, such as `ord_01_r1_c02_7f3a`. The last part differs between checkouts.
- `{slot}` is a number from 1 up, never 0, for resources that are numbered, such as `redis://localhost/{slot}`. A second run that is open at the same time, in any project on this machine, counts from 11. A standard Redis has 16 databases, so its `up` then fails and says so; use `{lane}` as a key prefix if you need more.
- `{port}` to `{port+9}` are ports no other open run on this machine gets. The script checks that they are free.
- `up` creates the resource empty, before a candidate starts and before each round of checks. `down` removes it, afterwards and also before `up`, so that something left by an interrupted run does not matter: write it so that it does not mind when there is nothing to remove. `setup` runs before `up`.
- `exclusive` is for something that cannot be split. Candidates then run one at a time, and `up` resets it in between. The `name` stands for the thing itself on the whole machine: while one run uses it, a run in another checkout or project that lists the same name has to wait, and is told who has it. Use the same name everywhere for the same thing.

The script refuses a resource that would be the same for everyone. It cannot know about one you do not list.

Who has which ports, slots and exclusive resources is noted in `/tmp/botsman-<user id>/`, so it holds for all your checkouts on this machine, and not for another user, another machine or a container with a `/tmp` of its own. An agent that runs in a sandbox has to be allowed to write there.

Commands get a clean environment: `PATH`, `HOME`, the user, the language and the terminal from your shell, then `regatta.env`, the resources, and a `TMPDIR` and `XDG_CACHE_HOME` of their own. Everything else in your shell stays out, also a `DATABASE_URL` that points at production. Name what the checks need in `pass_env`; its values are blanked in the logs. `HOME` is shared, so tools still find files such as `~/.npmrc`; set `HOME` in `regatta.env` to change that. An agent the script starts keeps your `HOME`, because its sign-in is there.

All checks run one at a time, in the same slot, with nothing else of the run alive, so every candidate is measured under the same conditions. A check that runs out of time is stopped with everything it started.

## Other coding agents

A Regatta can start coding agents that are installed on your computer and signed in there. botsman knows Claude Code and Codex. `botsman agents` lists them with their models. It installs nothing, signs in nowhere and stores no keys: each program uses its own sign-in, so the use is on your subscription or key.

Another program is one record. `{model}`, `{dir}` and `{prompt}` stand for the model, the folder the agent works in and a file with its task:

```json
"regatta": {
  "agents": ["claude", "codex", "grok"],
  "programs": {
    "grok": {
      "label": "Grok Build", "by": "xAI",
      "command": "grok", "models": "models",
      "run": "grok --no-auto-update --sandbox workspace --always-approve --cwd {dir} -m {model} -p \"$(cat {prompt})\""
    },
    "opencode": {
      "label": "OpenCode", "by": "the provider you set up in it",
      "command": "opencode",
      "run": "opencode run \"$(cat {prompt})\""
    }
  }
}
```

These two come from the documentation of the programs, and we have not run them. Neither closes the rest of your disk by default; the check below tells you what holds on your computer. OpenCode also hands its work to a background server, which would go on after the script has stopped the command: turn that off with `opencode service set disabled true`.

| Key | Meaning |
|---|---|
| `command`, `run`, `by` | Needed: the program, the shell command that starts it, and the company that gets the code. `run` starts in the folder of the agent, and the task also comes on its input |
| `label` | The name shown |
| `models` | A list of names, or the arguments that make the program print them, one per line |
| `login` | Arguments that end with 0 when you are signed in, such as `auth status` |
| `version` | Arguments that print the version. Default `--version` |
| `env`, `pass_env` | Fixed variables, and names of variables it may read from your shell, such as the name of its key. Everything else stays out |

**The check.** Before its first run on your computer, and after each update, a program gets a small task in an empty folder: write in it, run a program in it, read and write next to it, reach the internet and a server on this computer. One that cannot work does not take part. One that skips a step is asked once more, and does not take part when it skips it again. One that leaves its folder or reaches the internet takes part only after `botsman agents accept`, with your words. The result and the last line-up are in `.botsman/work/agents.json`, on your computer only.

**Its folder.** Each agent works in a small repository of its own under `.botsman/work/`, without the other candidates, your git folder, your git settings or files git does not know. Files that a git filter changes, such as those in Git LFS, are there the way git stores them, and a submodule is an empty folder: a task that needs their content is one for the agents of your session. Claude Code and Codex get settings that close your home folder, except for language tools and package caches, and the internet. So `setup` has to install what the project needs, or its packages lie in `node_modules` of the checkout, which agents may read. The folders on your `PATH` are open too, with the `lib` next to a `bin`; of a project of yours on the `PATH`, only that folder.

## The Linear mirror

Optional. `init --linear` adds `.github/workflows/linear-sync.yml`. Set `linear.team` in the config and the repository secret `LINEAR_API_KEY`. The sync runs one way, repository → Linear: epics become projects, tasks become issues, computed states pick the column. It only touches issues with its own label. Agents never run it.

## The GitHub Issues mirror

Optional. `init --github` adds `.github/workflows/github-sync.yml`; set `"github": { "issues": true }` in the config. It needs no secret: the workflow's own token is enough. One issue per task, an `epic:` label and a `state:` label, closed when the task is done or dropped. It runs one way, repository → issues, and only touches issues that carry its label and its marker. Agents never run it.
