---
name: bosun
description: Run a project's delivery through tasks, gates and agent pods. Use for ticket intake, readiness, task plans, builds, review rounds, handoffs, epic breakdown and verification, decisions, open questions, standups and delivery checks.
---

# bosun

Read `CLAUDE.md` and `docs/delivery/README.md` once per session for project rules, gates, definitions of Ready and Done and the acceptance criteria (AC) standard.

For intake, task work and agent dispatch, read [orchestration.md](references/orchestration.md) first. Advice and status requests stay read-only. Linear is read-only for agents. The publishing rules there apply to every command, including `take`, `build` and `done`.

## Commands

| Command | Read before acting |
|---|---|
| Ticket or batch from a tracker · coordinate a pod · resume a task | [references/orchestration.md](references/orchestration.md), then the relevant command below |
| `/bosun discover` | [references/discover.md](references/discover.md) |
| `/bosun discuss <EPIC>` | [references/discuss.md](references/discuss.md) |
| `/bosun breakdown <EPIC…>` · `breakdown --wave` | [references/breakdown.md](references/breakdown.md) |
| `/bosun next [area]` · `take <TASK>` · `done <TASK>` | [references/work.md](references/work.md) |
| `/bosun build <TASK>` | [references/build.md](references/build.md) |
| `/bosun verify <EPIC> [--gaps]` | [references/verify.md](references/verify.md) |
| `/bosun decide <ID>` | [references/decide.md](references/decide.md) |
| `/bosun ask` · `/bosun answer <Q>` | [references/questions.md](references/questions.md) |
| `/bosun sync` | [references/sync.md](references/sync.md) |
| `/bosun standup [--since 24h]` | run `bosun standup` and present it; add one line per item that needs a person |
| `/bosun check` · `/bosun board` | run `bosun check` or `bosun generate` and explain the result |

With no command, or a request in plain words, pick the command that fits and say which one you ran.

## The script

`node tools/bosun/bosun.ts <command>` (below: `bosun`) does everything deterministic. Never compute states, order, the graph, coverage, IDs or gates by hand. Run the script and read its output. `bosun` with no command lists every command.

| Script command | Use it for |
|---|---|
| `check [--coverage] [--staging [KEY]]` | Format, links, cycles, AC lint, contracts, gates on started and finished tasks. Run after every change to task, decision or question files. Fix every error. |
| `gate <breakdown\|take\|plan\|done> <ID>` | The hard gate before each step. A FAIL stops the step. |
| `next [area]` · `show <TASK>` · `epic [EPIC]` | What to take, what one task needs, where an epic stands |
| `brief <TASK\|EPIC>` · `review-pack <TASK>` · `pr-body <TASK>` | Files the agents read (`.bosun/work/<ID>/`), and the PR body |
| `ledger <TASK> …` | The build ledger and its rulings (in the plan file) |
| `conflicts [TASK]` | Files and modules shared with work in flight |
| `next-id` · `reserve` · `stage-list` · `stage-apply` | IDs and staging for parallel breakdown |
| `affected <DECISION>` · `standup` · `generate` · `config [key]` | Decision impact, the daily summary, local summaries, settings |
| `init` | Sets bosun up in a new project. Run once, from the bosun repository. |
| `sync linear` | Reserved for the repository's mirror. Agents must never run it. The separate `/bosun sync` command reconciles local docs. |

Settings are in `.bosun/config.json` (committed). A key that is missing means its default, and every gate is on by default. `bosun config` prints the merged settings, including the model for each agent role.

## Iron laws

These hold in every command. A person can lift one for one step by saying so in plain words; you never lift one yourself.

1. **No breakdown without a discussion.** `bosun gate breakdown <EPIC>` must pass.
2. **No code without an approved plan.** `bosun gate plan <TASK>` passes and the person said yes to the plan.
3. **No "done" without evidence.** Every AC has evidence its verify method accepts, and you ran the command that produced it in this session and read its output. `bosun gate done <TASK>` passes.
4. **Only decided decisions are a spec.** Proposed and open ones never lead to tables, queues, services or packages. A decision that looks wrong is raised, never worked around.
5. **IDs are never reused and never guessed.** Use `bosun next-id`, and `bosun reserve` whenever more than one agent writes.
6. **Computed states are never written by hand.** A task file stores `todo`, `done` or `dropped`. Nothing else.

## Red flags: stop when you think

| Thought | What it means |
|---|---|
| "This AC is obviously met" | No evidence yet. Run the test and read the output. |
| "The plan is basically in my head" | No plan file, so no conflict check, no review against it, no resume after a reset. |
| "The decision is proposed, but it's clearly where we'll land" | It is not a spec. Build behind `placeholders`, or wait. |
| "I'll just fix this small thing in the other module too" | Scope creep. It becomes a new task. |
| "The gate is wrong here" | Say so to the person, with the gate output. Do not route around it. |
| "I'll pick the next ID myself, nobody else is planning right now" | Reserve it. Agents run in parallel. |
| "The reviewer is being pedantic" | Answer each finding: fix it, or explain why it is not a defect. Never ignore one. |
| "Done, just need to tick the boxes" | Ticking is the last step, after the evidence. |

## Rules that apply to every command

- **Sources.** The project's requirements documents are inputs. `docs/architecture/` is the spec. `docs/decisions/` holds why. `docs/delivery/` holds the work. A task links to these; it never restates a design. When a task and the architecture disagree, the architecture wins and the task is fixed.
- **CLAUDE.md wins.** The project's own rules, for example who owns which kind of decision, apply inside every command.
- **The config is the project.** Folders, ID formats, decision kinds, modules, the name of the requirements document, wording rules and models come from `.bosun/config.json`. Where this skill shows a default (`docs/delivery`, `ADR-nnn`, `task/`), `bosun config` has the project's value.
- **Show before you write.** For discover, discuss, breakdown, decide and sync: show the plan of changes (files, IDs, links) and wait for a yes. For take and done: act, then report. For build: the plan needs a yes; after that the loop runs on its own until it is done or blocked.
- **Agents start cold.** Dispatch from the brief and the role file in `.claude/agents/`. Follow [orchestration.md](references/orchestration.md) for role selection, models and write access.
- **English** in every file you write. Answer the person in the language they use.
- **One task, one branch, one PR, one person.** Branch name `task/<ID>-<slug>` (prefix from `bosun config git.branch_prefix`).
- After writing files, run `bosun check`. Report errors you could not fix.
