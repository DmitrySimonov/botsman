# /botsman decide <ID>

Record a new decision, or change one, and carry it to the docs and the tasks. `<ID>` is an existing decision ID, or `new` for a new one. A new ID uses the prefix in `botsman config decisions.new_prefix` (`ADR` by default): `botsman next-id ADR`, or `botsman reserve ADR --for <KEY>` when agents are planning in parallel.

An architectural ruling from a build ledger (`botsman ledger <TASK>`) comes here as `new`: its context is the task, its options are the ones the implementer weighed. When it is written, mark the ruling with `botsman ledger <TASK> --promote Rn --to <DECISION>`.

## Steps

1. **Check against the requirements.** Follow the project's rules in CLAUDE.md. If it contradicts a criterion, a rule or a status, stop. Name the item and what would change, and wait for the developer to confirm. A confirmed departure goes in `departure`.
2. **Who decides.** Each decision kind is a folder under `docs/decisions/` (`botsman config decisions.kinds`). A kind with `answered_by` belongs to that person or role: without their answer, write it as `proposed`, never `decided`.
3. **Write the decision file** from `docs/delivery/_templates/decision.md`:
   - **Options** with pros and cons, **Decision**, and **Consequences** as numbered rules `C1…Cn`. Tasks cite them (`ADR-011/C2`), so each must be a rule a reviewer can check.
   - `scope`: the modules it constrains (`botsman config modules`), or `all`.
   - `date`: today. A change to a decided decision also bumps `date`. That is what marks tasks stale.
   - Append to **History**.
   - Replacing a decision: write a new one with `supersedes`, set the old one to `superseded` with `superseded_by`. Never rewrite an old decision's text.
4. **Update the architecture docs** (CLAUDE.md steps 2–4): find every mention, update each, make sure it reaches its usual homes.
5. **Carry it to the tasks.** Run `botsman affected <ID>` and show the plan:
   - `waits_on` → when decided, move it to `decisions`, add a **Decisions applied** line, and update requirements and AC.
   - `placeholders` → when decided, the values can be filled. If that is real work, add a small task. Otherwise add a Log line.
   - `decisions` (changed or superseded) → rewrite the affected requirements and AC now if the change is clear. Otherwise leave the task stale: `check` and `next` show it until someone runs `take` on it.
   - **done tasks** are never reopened. Add a new follow-up task that `blocked_by` nothing and links the old one in `related`.
   - same modules, not linked → ask whether each one applies. Add it to `decisions` if so.
   - Bump `decisions_synced` on every task you brought up to date.
6. Run `botsman check`, fix errors, run `botsman generate`. One PR holds the decision, the docs and the tasks.
