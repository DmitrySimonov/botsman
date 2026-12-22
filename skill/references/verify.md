# /bosun verify <EPIC> [--gaps]

Check that an epic delivers its goal, not only that its tasks are ticked. Tasks can all be done and the epic still fail: a flow breaks between two tasks, an exit criterion was never anybody's AC, a requirement criterion fell through.

## When

`bosun epic <EPIC>` says every task is done (`bosun check` also warns). Verify again after new tasks of the epic are done.

## Run

1. `bosun epic <EPIC>` and `bosun brief <EPIC>`: exit criteria, requirement criteria of its groups and their coverage, the tasks.
2. Start a `bosun-verifier` using the [model selection rules](orchestration.md#model-selection). Give it the epic ID and brief path. It checks the following on the base branch with everything merged.
   - each **exit criterion**: run the end-to-end check it describes, or the tests that prove it, and read the output;
   - each **requirement criterion** of the epic's groups: the AC that traces it, and the evidence of that AC;
   - **joints**: every `consumes` of the epic's tasks meets its producer as built (names, shapes);
   - **decisions** in the epic's modules decided since the tasks were done: are they followed?
3. It writes `docs/delivery/epics/<E>/VERIFICATION.md`:

   ```markdown
   # E06 · Catalog and stock levels — verification, 2026-12-20

   | Check | Result | Evidence |
   |---|---|---|
   | Exit: a stock change reaches a customer's screen within the max age | pass | `npm run test:e2e stock` (run 2026-12-20) |
   | 10.3 an older message never replaces a newer stock level | pass | CAT-04/AC2 → packages/catalog/test/ordering.test.ts |
   | Exit: a stock snapshot is recorded for every closed day | **fail** | no task records snapshots for bundles |

   ## Gaps
   - **V1** Stock snapshots for bundles are never recorded (10.8). Needs a task.
   ```

   One row per check. `pass`, `fail` or `not checked` (with why). A failed check is a gap, numbered `V1…`.
4. Show the report to the person.
   - All pass: set `verified: <today>` in EPIC.md. Run `bosun check`.
   - Gaps: do not set `verified`.

## --gaps

For each gap, plan the work that closes it: a new task in the epic (`bosun next-id <EPIC>`) with AC that trace the failed criterion, linked in the gap line (`→ CAT-09`). Use the breakdown rules ([breakdown.md](breakdown.md)). Show the new tasks and wait for a yes. When they are done, verify again.
