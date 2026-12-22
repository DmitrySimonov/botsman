<!-- bosun -->
## Decisions (`docs/decisions/`)

One file per decision, with its options, the decision, numbered consequences (`C1`, `C2`) and its history. This folder owns the decision log.

- One folder per decision kind. The kinds and their ID formats are in `.bosun/config.json` (`decisions.kinds`).
- `status` is `open`, `proposed`, `decided`, `superseded` or `rejected`. Only `decided` is a spec.
- A decision is never rewritten. A change is a new decision that `supersedes` the old one, or, for a small correction, a new `date` and a History line. Either one marks the tasks that rely on it as stale.
- `scope` names the modules the decision constrains, or `all`. The `bosun` script uses it to show every task the decisions that apply to it.
- The index `docs/decisions/README.md` is generated locally by `node tools/bosun/bosun.ts generate`. Don't edit or commit it.

## Delivery (`docs/delivery/`)

The whole scope as epics and tasks: decisions, spikes, code, infrastructure, tests and operations. The process, the file format, the computed states, the Definition of Ready and Done and the acceptance-criteria rules are in `docs/delivery/README.md`. Run it with the `/bosun` skill. For ticket intake, agent assignments and handoffs, follow the [orchestration guide](.claude/skills/bosun/references/orchestration.md).

- One folder per epic in `docs/delivery/epics/`, with `EPIC.md` and one file per task (`ORD-04-placement-transaction.md`). Open questions are in `docs/delivery/questions/`.
- Work flows task by task through `/bosun next`, `take` and `done`. External priorities can narrow the selection. Keep schedules and estimates out of the repo.
- Each step has a gate (`node tools/bosun/bosun.ts gate <breakdown|take|plan|done> <ID>`): no breakdown before `/bosun discuss`, no code before an approved plan in `plans/<ID>.md`, no `status: done` without evidence under every AC. Don't go past a failed gate unless the developer says so.
- A plan's `## Ledger` records the build. An architectural ruling made while building becomes a decision before the task is done.
- `/bosun build <ID>` runs the implementer and reviewer agents; `/bosun verify <EPIC>` checks a finished epic. Settings, including the model per agent role, are in `.bosun/config.json`.
- A task file stores only `todo`, `done` or `dropped`. Blocked, ready, waiting on a decision, stale, in progress and in review are computed by `node tools/bosun/bosun.ts` from the links and from open branches and pull requests. Never write them by hand.
- Tasks link to the requirements, the architecture docs and the decisions instead of repeating them. When a task and the architecture disagree, the architecture doc wins and the task is fixed.
- A task that builds something proposed or open lists that decision in `waits_on`. A decision that is only a parameter goes in `placeholders`, and the task is built with marked placeholder config.
- Never reuse an ID (task, decision or question). Removed work is `status: dropped`. When scope changes, add or split tasks and fix the `blocked_by` lists that point at them.
- After changing any file in `docs/delivery/` or `docs/decisions/`, run `node tools/bosun/bosun.ts check` and fix every error.
- `BOARD.md`, `ROADMAP.md` and `COVERAGE.md` are generated locally and are in `.gitignore`, as are `.bosun/work/` (agent briefs) and `.bosun/staging/` (breakdowns not applied yet). Don't edit or commit them.
- When the plan is mirrored to a tracker such as Linear, the mirror is read-only for agents: change tasks in the repo, never run the sync by hand or expose its key. An explicit `/bosun done <ID>` authorizes the [handoff](.claude/skills/bosun/references/orchestration.md#publishing). Other publishing actions, including merging, need separate authorization.

## How references are written

- `ORD-04` is a task, and `ORD-04/AC3` is its acceptance criterion 3. `E05` is an epic, and `E05` G2 is gray area 2 in its Discussion. `Q-007` is an open question. `ORD-04` R1 is ruling 1 in its plan's ledger.
- `ADR-006/C1` is consequence 1 of decision ADR-006.
