# /botsman breakdown <EPIC…> · breakdown --wave

Split epics into tasks with links, contracts and acceptance criteria. One epic is planned by one `botsman-planner` agent. Several epics are planned at the same time, each agent in its own staging folder, and nothing reaches the repo until the person says yes.

## 1. Pick the epics

- `breakdown E05`: that epic. `breakdown E02 E03`: those epics.
- `breakdown E05 --more "what to add"`: the epic already has tasks and gets more ([below](#adding-to-an-epic-that-has-tasks)). `breakdown` on an epic with tasks and no `--more` means the same thing: ask what is to be added.
- `breakdown --wave`: run `botsman epic`. Take the lowest breakdown wave. An epic is planned after the epics it depends on, so its tasks can link to theirs. Plan at most `botsman config breakdown.parallel` epics at once.

When there is nothing to break down, stop here, say why, and offer the next command:

- **No epics yet**: `botsman epic` names the step that comes first, `/botsman intake` when nothing is written down, `/botsman discover` when the requirements are ready.
- **An unknown epic**: show the ones there are. A new goal is `/botsman epic add`.
- **`--wave` and every epic has tasks**: say so, and go on with `botsman next`. More work for an epic is `--more`.

## 2. Gate

For each epic run `botsman gate breakdown <EPIC>`. A FAIL on the discussion means `/botsman discuss <EPIC>` first ([discuss.md](discuss.md)). A FAIL on "not filled in" means the epic says too little to cut tasks from: name the empty sections, ask the person for them, write them, then discuss.

The gate sees empty sections, not thin ones. Read the epic yourself before you start a planner. When the goal could mean two different products, when no exit criterion can be checked, or when its criteria groups are missing, list what is unclear and offer the command that settles it: `/botsman discuss` for a gray area, `/botsman intake` for a requirement, `/botsman ask` for a question someone else has to answer. A warning that an upstream epic has no tasks yet means this epic's `consumes` will stay unresolved: say so, and plan it anyway only if the person agrees.

## 3. Brief and dispatch

For each epic:

1. `botsman brief <EPIC>` writes `.botsman/work/<EPIC>/brief.md`: where to write, how to get IDs, the epic with its discussion, every requirement criterion to trace, the decisions in its modules, what other tasks already produce, and the tasks of the epics it depends on.
2. Start one `botsman-planner` agent per epic in parallel using the [model selection rules](orchestration.md#model-selection). Give each the epic ID and brief path.

Each planner writes only inside `.botsman/staging/<EPIC>/`, reserves every shared ID with `botsman reserve`, and ends when `botsman check --staging <EPIC>` has no errors. It returns a report: the task table, the epic's task graph (Mermaid), requirement criteria still untraced, new questions and decision tasks, and proposed edits to files outside its epic.

## 4. Review with the person

When all planners are back:

1. `botsman check --staging` (every staged set together) and `botsman stage-list`.
2. Show, per epic: the task table (ID, title, kind, area, blocked_by, waits_on, placeholders, produces, consumes, AC count), the graph, untraced criteria, and the proposed edits outside the epic.
3. Show what crosses epics: a `consumes` with no producer, two producers of one artifact, new decision tasks, new questions.
4. Wait for a yes per epic. Fix what the person asks for in the staged files (yourself, or by resuming that planner with the answer).

## 5. Apply

1. `botsman stage-apply <EPIC>` for each approved epic. It refuses while its check has errors.
2. Apply the approved edits to files outside the epics (other epics' tasks: `blocked_by`, `related`). One writer, after the planners, so nothing collides.
3. `botsman check`, fix every error, then `botsman generate`.
4. Report: tasks written, how many are ready now, criteria still uncovered, new questions and decision tasks, and the next wave (`botsman epic`).

## Adding to an epic that has tasks

Work was found that the first breakdown did not see: a new scenario, criteria added by `/botsman intake`, something learned while building. One or two tasks go in with [/botsman add](work.md#add-epic-title). For more than that, or when the new tasks depend on each other, break the addition down:

1. **Say what is added, and where it comes from.** New criteria (`botsman criteria`, and the brief lists the ones no task traces), a decision, or the person's own words. If it changes the epic's goal or scope, update `EPIC.md` first and show the change. If it opens a gray area the discussion did not settle, add it to the `## Discussion` with the person's answer before going on ([discuss.md](discuss.md)); the gate only checks that a discussion happened, so this is on you.
2. **Does it belong here?** Work with its own goal, its own modules or its own criteria group is a new epic: `botsman epic add` ([discover.md](discover.md#one-more-epic)). Say so and let the person choose.
3. **Brief and dispatch as above**, with one more line in the planner's instructions: what to add, in the person's words. `botsman brief <EPIC>` already lists the epic's tasks with their states and the criteria still untraced.
4. **The existing tasks are fixed.** The planner writes only new files with new IDs. A task in flight or done is never edited. A `todo` task nobody has taken may get a new `blocked_by` or `related`, as a proposed edit you apply in step 5 after the person's yes. If an existing task is made wrong by the addition, that is a `dropped` status and a new task, never a rewrite under the same ID.
5. **Review and apply as above.** In the review, show the new tasks against the old ones: what links to what, and which ready tasks become blocked.
6. **If the epic was verified**, set `verified: null` in its `EPIC.md`: it has unfinished work again, and `/botsman verify` runs once more when the new tasks are done.

## The rules a planner follows

They are the same when you break down an epic by hand, without an agent.

### Cut the tasks

A task is **one PR for one person**.

1. **Decisions and spikes first.** Anything the epic cannot build without, and that no task already covers, becomes a `decision` or `spike` task (in the decisions epic with a reserved ID, when `botsman config ids.decision_epic` names one), or a `waits_on` on a decision someone else owns.
2. **Contracts.** Plan the checked API contract as the first step of its producer (`contract: pending`, `produces: [contract:<name>]`). A frontend task needing only the shape lists `<ID>#contract` in `blocked_by` and `consumes: [contract:<name>]`. If the contract must land independently, propose a separate producer task for approval, assign it sole ownership of that artifact and update its consumers' dependencies. Follow [orchestration.md](orchestration.md) before starting a consumer.
3. **Schema with its invariants.** Tables, constraints and triggers from the data design travel with the first task that needs them (`produces: [table:<schema.table>]`), not in a separate "create all tables" task.
4. **One flow, one task.** A key flow of the architecture is one task even if it spans modules.
5. **Tests that cross tasks** (shared fixtures, end-to-end journeys) are their own `test` tasks.
6. **Keep the graph shallow.** A dependency must be real: "cannot start until X is merged". "Nice to have X first" goes in `related`.

### Produces and consumes

Name what passes between tasks as `kind:name`: `contract:orders.place`, `table:orders.orders`, `event:order.placed`, `job:close-day`, `config:quote-max-age`, `lib:provider-call`, `component:app-shell`, `page:checkout`, `fixture:golden-orders`. One producer per artifact. A task that consumes something lists its producer in `blocked_by` (`#contract` for a contract). `botsman check` reports a consumer with no producer and a producer that is not upstream.

### Fill each task

Use `docs/delivery/_templates/task.md`. Then:

- `id`: the epic prefix plus the next free number (`botsman next-id <EPIC>`). Never reuse.
- `blocked_by`, `waits_on`, `placeholders`, `decisions`, `settles` as in `docs/delivery/README.md`.
- `size`: `standard`, unless the task is a change one person finishes in one sitting with at most `botsman config small.max_ac` AC, no contract and nothing another task waits on for its design; then `small` (no plan, fewer review rounds). List the small ones in your report so the person can object.
- `decisions_synced`: today.
- `touches`: module names (`botsman config modules` when the project lists them), with `:read` for read-only use, as in `billing:read`.
- `criteria`: the criteria this task delivers. `refs`: sections of the documents in `botsman config paths.architecture`, written in the form `botsman config refs` sets (by default `01 §6 Request context`: file prefix, section, title) so `botsman brief` can pull them. A project with no such documents leaves `refs` empty and traces its AC to criteria, decisions or `own`.
- **Decisions applied**: run `botsman show <ID>` (with `--staging` while staged) and answer every decision in its "Must apply" list: what it means for this task, or why it does not apply. "Also in scope" ones only when they matter.
- **Acceptance criteria**: the AC standard in `docs/delivery/README.md`. Every requirement criterion of the epic's groups ends up in at least one AC trace. Each AC has a verify method. Code tasks have a negative AC.
- **Questions**: a missing fact becomes a question (reserved `Q` ID) listed in `questions`.
