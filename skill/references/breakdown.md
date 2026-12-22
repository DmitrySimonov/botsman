# /bosun breakdown <EPIC…> · breakdown --wave

Split epics into tasks with links, contracts and acceptance criteria. One epic is planned by one `bosun-planner` agent. Several epics are planned at the same time, each agent in its own staging folder, and nothing reaches the repo until the person says yes.

## 1. Pick the epics

- `breakdown E05`: that epic. `breakdown E02 E03`: those epics.
- `breakdown --wave`: run `bosun epic`. Take the lowest breakdown wave. An epic is planned after the epics it depends on, so its tasks can link to theirs. Plan at most `bosun config breakdown.parallel` epics at once.

## 2. Gate

For each epic run `bosun gate breakdown <EPIC>`. A FAIL on the discussion means `/bosun discuss <EPIC>` first ([discuss.md](discuss.md)). A warning that an upstream epic has no tasks yet means this epic's `consumes` will stay unresolved: say so, and plan it anyway only if the person agrees.

## 3. Brief and dispatch

For each epic:

1. `bosun brief <EPIC>` writes `.bosun/work/<EPIC>/brief.md`: where to write, how to get IDs, the epic with its discussion, every requirement criterion to trace, the decisions in its modules, what other tasks already produce, and the tasks of the epics it depends on.
2. Start one `bosun-planner` agent per epic in parallel using the [model selection rules](orchestration.md#model-selection). Give each the epic ID and brief path.

Each planner writes only inside `.bosun/staging/<EPIC>/`, reserves every shared ID with `bosun reserve`, and ends when `bosun check --staging <EPIC>` has no errors. It returns a report: the task table, the epic's task graph (Mermaid), requirement criteria still untraced, new questions and decision tasks, and proposed edits to files outside its epic.

## 4. Review with the person

When all planners are back:

1. `bosun check --staging` (every staged set together) and `bosun stage-list`.
2. Show, per epic: the task table (ID, title, kind, area, blocked_by, waits_on, placeholders, produces, consumes, AC count), the graph, untraced criteria, and the proposed edits outside the epic.
3. Show what crosses epics: a `consumes` with no producer, two producers of one artifact, new decision tasks, new questions.
4. Wait for a yes per epic. Fix what the person asks for in the staged files (yourself, or by resuming that planner with SendMessage).

## 5. Apply

1. `bosun stage-apply <EPIC>` for each approved epic. It refuses while its check has errors.
2. Apply the approved edits to files outside the epics (other epics' tasks: `blocked_by`, `related`). One writer, after the planners, so nothing collides.
3. `bosun check`, fix every error, then `bosun generate`.
4. Report: tasks written, how many are ready now, criteria still uncovered, new questions and decision tasks, and the next wave (`bosun epic`).

## The rules a planner follows

They are the same when you break down an epic by hand, without an agent.

### Cut the tasks

A task is **one PR for one person**.

1. **Decisions and spikes first.** Anything the epic cannot build without, and that no task already covers, becomes a `decision` or `spike` task (in the decisions epic with a reserved ID, when `bosun config ids.decision_epic` names one), or a `waits_on` on a decision someone else owns.
2. **Contracts.** Plan the checked API contract as the first step of its producer (`contract: pending`, `produces: [contract:<name>]`). A frontend task needing only the shape lists `<ID>#contract` in `blocked_by` and `consumes: [contract:<name>]`. If the contract must land independently, propose a separate producer task for approval, assign it sole ownership of that artifact and update its consumers' dependencies. Follow [orchestration.md](orchestration.md) before starting a consumer.
3. **Schema with its invariants.** Tables, constraints and triggers from 02 §4 travel with the first task that needs them (`produces: [table:<schema.table>]`), not in a separate "create all tables" task.
4. **One flow, one task.** A key flow of the architecture is one task even if it spans modules.
5. **Tests that cross tasks** (golden fixtures, replay, end-to-end) are their own `test` tasks.
6. **Keep the graph shallow.** A dependency must be real: "cannot start until X is merged". "Nice to have X first" goes in `related`.

### Produces and consumes

Name what passes between tasks as `kind:name`: `contract:orders.place`, `table:orders.orders`, `event:order.placed`, `job:close-day`, `config:quote-max-age`, `lib:provider-call`, `component:app-shell`, `page:checkout`, `fixture:golden-orders`. One producer per artifact. A task that consumes something lists its producer in `blocked_by` (`#contract` for a contract). `bosun check` reports a consumer with no producer and a producer that is not upstream.

### Fill each task

Use `docs/delivery/_templates/task.md`. Then:

- `id`: the epic prefix plus the next free number (`bosun next-id <EPIC>`). Never reuse.
- `blocked_by`, `waits_on`, `placeholders`, `decisions`, `settles` as in `docs/delivery/README.md`.
- `decisions_synced`: today.
- `touches`: module names (`bosun config modules` when the project lists them), with `:read` for read-only use, as in `billing:read`.
- `criteria`: the criteria this task delivers. `refs`: architecture sections, written as `01 §6 Request context` (file prefix, section, title) so `bosun brief` can pull them.
- **Decisions applied**: run `bosun show <ID>` (with `--staging` while staged) and answer every decision in its "Must apply" list: what it means for this task, or why it does not apply. "Also in scope" ones only when they matter.
- **Acceptance criteria**: the AC standard in `docs/delivery/README.md`. Every requirement criterion of the epic's groups ends up in at least one AC trace. Each AC has a verify method. Code tasks have a negative AC.
- **Questions**: a missing fact becomes a question (reserved `Q` ID) listed in `questions`.
