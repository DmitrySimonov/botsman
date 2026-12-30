---
name: botsman
description: Run a project's delivery through tasks, gates and agent pods. Use for ticket intake, readiness, task plans, builds, review rounds, handoffs, epic breakdown and verification, decisions, open questions, standups and delivery checks.
---

# botsman

Read `CLAUDE.md` and `docs/delivery/README.md` once per session for project rules, gates, definitions of Ready and Done and the acceptance criteria (AC) standard.

For intake, task work and agent dispatch, read [orchestration.md](references/orchestration.md) first. Advice and status requests stay read-only. Linear and the GitHub Issues mirror are read-only for agents. The publishing rules there apply to every command, including `take`, `build` and `done`.

## Commands

| Command | Read before acting |
|---|---|
| Ticket or batch from a tracker · coordinate a pod · resume a task | [references/orchestration.md](references/orchestration.md), then the relevant command below |
| `/botsman intake` | [references/intake.md](references/intake.md) |
| `/botsman discover` | [references/discover.md](references/discover.md) |
| `/botsman discuss <EPIC>` | [references/discuss.md](references/discuss.md) |
| `/botsman epic add <title>` (one more epic in an existing plan) | [references/discover.md](references/discover.md#one-more-epic) |
| `/botsman breakdown <EPIC…>` · `breakdown --wave` · `breakdown <EPIC> --more "…"` | [references/breakdown.md](references/breakdown.md) |
| `/botsman add [EPIC] <title>` | [references/work.md](references/work.md#add-epic-title) |
| `/botsman next [area]` · `take <TASK> [--take-over]` · `done <TASK>` | [references/work.md](references/work.md) |
| `/botsman build <TASK>` | [references/build.md](references/build.md) |
| `/botsman regatta <TASK> [--candidates N]` · `regatta ideas <TASK>` · `regatta status` · `resume` · `adopt <TASK> <C>` · `cancel` · `clean` (several agents look for a way, or build candidates for one task, also with other coding agents of this computer; only when the person asks for it or agrees) | [references/regatta.md](references/regatta.md) |
| `/botsman verify <EPIC> [--gaps]` | [references/verify.md](references/verify.md) |
| `/botsman decide <ID>` | [references/decide.md](references/decide.md) |
| `/botsman ask` · `/botsman answer <Q>` | [references/questions.md](references/questions.md) |
| `/botsman sync` | [references/sync.md](references/sync.md) |
| `/botsman standup [--since 24h]` | run `botsman standup` and present it; add one line per item that needs a person |
| `/botsman inbox [who]` | run `botsman inbox [who]` and present it: what waits on which person, most held work first. Read-only. |
| `/botsman check` · `/botsman board` | run `botsman check`, or `botsman board` (one HTML page in `.botsman/work/board.html`; tell the person the path, and that `botsman board --serve` gives a page that stays current) and `botsman generate` (the Markdown summaries) |

With no command, or a request in plain words, pick the command that fits and say which one you ran.

## The script

`node tools/botsman/botsman.mts <command>` (below: `botsman`) does everything deterministic. Never compute states, order, the graph, coverage, IDs or gates by hand. Run the script and read its output. `botsman` with no command lists every command.

| Script command | Use it for |
|---|---|
| `check [--coverage] [--staging [KEY]]` | Format, links, cycles, AC lint, contracts, gates on started and finished tasks. Run after every change to task, decision or question files. Fix every error. |
| `gate <breakdown\|take\|plan\|done> <ID>` | The hard gate before each step. A FAIL stops the step. |
| `next [area]` · `show <TASK>` · `epic [EPIC]` | What to take (and which claims are idle), what one task needs with its lane, where an epic stands |
| `intake [--scaffold] [--architecture]` · `criteria [add "Group" "Text"…]` | Where the project stands before its first epic, and the requirement criteria with their IDs |
| `add [EPIC] "Title" [--size small]` | One new task from the template with the next free ID |
| `epic add "Title" [--prefix] [--depends-on] [--groups] [--modules]` | One new epic from the template with the next free epic ID |
| `brief <TASK\|EPIC>` · `review-pack <TASK>` · `pr-body <TASK>` | Files the agents read (`.botsman/work/<ID>/`), and the PR body |
| `approve <TASK> --by "<name>" --words "<what they said>"` | Records the person's yes to this version of the plan. Only after they gave it |
| `agents` · `agents <check\|accept>` | The coding agents on this computer: models, what their fence holds, a line-up to propose |
| `regatta <TASK>` · `regatta <ideas\|run\|begin\|submit\|verify\|evaluate\|status\|resume\|adopt\|cancel\|clean> <TASK> …` | The deterministic half of a Regatta: baseline, worktrees, checks, report, adoption |
| `ledger <TASK> …` | The build ledger and its rulings (in the plan file) |
| `conflicts [TASK]` | Files and modules shared with work in flight |
| `next-id` · `reserve` · `stage-list` · `stage-apply` | IDs and staging for parallel breakdown |
| `affected <DECISION>` · `standup` · `inbox [who]` · `generate` · `board` · `config [key]` | Decision impact, the daily summary, what waits on a person, local summaries, the board page, settings |
| `evidence <EPIC\|TASK> [--run]` | The test files behind finished work, and running them again (config `verify.test_command`) |
| `init` · `uninstall` · `version` | Set botsman up in a project or update it (`npx botsman@latest init [--update]`), take it out again, print the script version. Run them only when the person asks. |
| `sync linear` · `sync github` | Reserved for the repository's mirrors (Linear, GitHub Issues). Agents must never run them without `--dry-run`. The separate `/botsman sync` command reconciles local docs. |

`check`, `next`, `show`, `epic`, `gate`, `conflicts`, `add`, `inbox`, `intake`, `criteria`, `evidence`, `board`, `agents` and `regatta status` take `--json` (each output carries `schema`); `botsman json` prints every task with its computed state. Use them when you need a value, not a summary.

Settings are in `.botsman/config.json` (committed). A key that is missing means its default, and every gate is on by default. `botsman config` prints the merged settings, including the model for each agent role.

## Iron laws

These hold in every command. A person can lift one for one step by saying so in plain words; you never lift one yourself.

1. **No breakdown without a discussion.** `botsman gate breakdown <EPIC>` must pass.
2. **No code without an approved plan.** `botsman gate plan <TASK>` passes and the person said yes to the plan, in the version that is there now (`botsman approve` records it). A committed plan is not an approved one. A task with `size: small` needs no plan when the gate says so; its size is set in the task file with the person's yes, never chosen mid-task to skip a step.
3. **No "done" without evidence.** Every AC has evidence its verify method accepts, and you ran the command that produced it in this session and read its output. `botsman gate done <TASK>` passes.
4. **Only decided decisions are a spec.** Proposed and open ones never lead to tables, queues, services or packages. A decision that looks wrong is raised, never worked around.
5. **IDs are never reused and never guessed.** Use `botsman next-id`, and `botsman reserve` whenever more than one agent writes.
6. **Computed states are never written by hand.** A task file stores `todo`, `done` or `dropped`. Nothing else.

## Red flags: stop when you think

| Thought | What it means |
|---|---|
| "This AC is obviously met" | No evidence yet. Run the test and read the output. |
| "The plan is basically in my head" | No plan file, so no conflict check, no review against it, no resume after a reset. |
| "The decision is proposed, but it's clearly where we'll land" | It is not a spec. Build behind `placeholders`, or wait. |
| "I'll just fix this small thing in the other module too" | Scope creep. It becomes a new task. |
| "This one is small, I'll skip the plan" | The lane comes from `size` in the task file (`botsman show`). Changing it is the person's call, before the work starts. |
| "Nobody has touched that branch, I'll just take the task" | Ask the holder first. Then `take --take-over`, on their branch. |
| "The gate is wrong here" | Say so to the person, with the gate output. Do not route around it. |
| "I'll pick the next ID myself, nobody else is planning right now" | Reserve it. Agents run in parallel. |
| "The reviewer is being pedantic" | Answer each finding: fix it, or explain why it is not a defect. Never ignore one. |
| "Done, just need to tick the boxes" | Ticking is the last step, after the evidence. |

## Rules that apply to every command

- **Sources.** The project's requirements documents are inputs. `docs/architecture/` is the spec. `docs/decisions/` holds why. `docs/delivery/` holds the work. A task links to these; it never restates a design. When a task and the architecture disagree, the architecture wins and the task is fixed.
- **CLAUDE.md wins.** The project's own rules, for example who owns which kind of decision, apply inside every command.
- **The config is the project.** Folders, ID formats, decision kinds, modules, the name of the requirements document, wording rules and models come from `.botsman/config.json`. Where this skill shows a default (`docs/delivery`, `ADR-nnn`, `task/`), `botsman config` has the project's value.
- **Show before you write.** For intake, discover, discuss, breakdown, decide and sync: show the plan of changes (files, IDs, links) and wait for a yes. For take and done: act, then report. For build: the plan needs a yes; after that the loop runs on its own until it is done or blocked.
- **Never end on a dead end.** When a command cannot go on (an empty project, an unknown ID, nothing ready, a gate that fails, an epic or a task that says too little), tell the person three things: what is missing, why the command needs it, and which command to run next. Take them from the script's output: `next` ends with "What to do now", and a refusal names the next command. Offer one step first, the one that unblocks the most, and start it on a yes. Never fill the gap with a guess, and never invent an epic, a requirement or an answer to get past a gate.
- **Agents start cold.** Dispatch from the brief and the role file in `.claude/agents/`. Follow [orchestration.md](references/orchestration.md) for role selection, models and write access.
- **English** in every file you write. Answer the person in the language they use.
- **Step labels.** When the app shows the person a list of steps, `build`, `take`, `done` and `regatta` use the labels in their reference file, so that every run looks the same: the same steps in the same order, translated into the person's language. Leave out a step this task does not have, and add one only for something the person asked for on top. If a list with other words is already up, replace it. When one command runs inside another, keep the list of the outer one. A step is finished when its work is, not before.
- **One task, one branch, one PR, one person.** Branch name `task/<ID>-<slug>` (prefix from `botsman config git.branch_prefix`).
- After writing files, run `botsman check`. Report errors you could not fix.
