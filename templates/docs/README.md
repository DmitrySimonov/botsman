# Delivery

The tasks live in [`epics/`](epics/). Use the [bosun skill](../../.claude/skills/bosun/SKILL.md) in Claude Code (`/bosun next`). It runs `node tools/bosun/bosun.ts` for everything that can be computed.

**No sprints or estimates in the repo.** External priorities can narrow the selection. The task graph determines readiness.

## Where things live

| Folder | Holds | Written by |
|---|---|---|
| the requirements documents | The inputs | whoever owns the product |
| `docs/architecture/` | **What** we build: the spec | people, through PRs |
| `docs/decisions/` | **Why**: one file per decision, with its history | people, `/bosun decide` |
| `docs/delivery/epics/<E>/` | **The work**: `EPIC.md`, one file per task, `plans/<ID>.md` per taken task, `VERIFICATION.md` when verified | people, `/bosun` |
| `docs/delivery/questions/` | Facts we are waiting for | people, `/bosun ask` |
| `docs/delivery/_templates/` | Templates for the files above | — |
| `docs/delivery/sources/criteria.tsv` | Optional. Requirement criteria for the coverage check: tab-separated group, part, group title, criterion ID, text (config `paths.criteria`) | people |
| `.bosun/config.json` | Folders, ID formats, decision kinds, modules, wording rules, gates, models per agent role, review caps | people |
| `.claude/agents/bosun-*.md` | Agent roles, used through the [orchestration guide](../../.claude/skills/bosun/references/orchestration.md) | people |
| `BOARD.md`, `ROADMAP.md`, `COVERAGE.md`, `docs/decisions/README.md` | Summaries | `bosun generate`, **local only**, in `.gitignore` |
| `.bosun/work/`, `.bosun/staging/` | Agent briefs, review packs, staged breakdowns | `bosun`, **local only**, in `.gitignore` |

## The loop

```mermaid
flowchart LR
  DI["/bosun discuss E<br/>gray areas settled"] --> B["/bosun breakdown<br/>planners in parallel, staged, applied on a yes"]
  B --> N["/bosun next"]
  N --> T["/bosun take ID<br/>gate, decisions, branch, draft PR, plan"]
  T --> W["code by hand,<br/>or /bosun build ID"]
  W --> D["/bosun done ID<br/>on the branch: evidence, gate, status done"]
  D --> R["PR ready, reviewed, merged<br/>the merge closes the task"]
  R --> N
  R -. "last task of the epic" .-> V["/bosun verify E<br/>exit criteria, gaps"]
  W -. "new work found" .-> NEW["new task, with its blockers"]
  W -. "missing fact or a choice" .-> Q["/bosun ask · /bosun decide"]
```

`next` ranks ready tasks only by the graph: first the longest chain of work behind a task, then how many tasks it frees, with a contract-first hint, and tasks whose modules someone is already changing go last. It shows 3–5, with the reason. You pick.

## Gates

Each step has a gate. `bosun gate <step> <ID>` prints what passes and what fails and exits 1 on a failure. The skill does not go past a failed gate unless a person says so. Gates can be turned off one by one in `.bosun/config.json`; all are on by default.

| Gate | Before | Fails when |
|---|---|---|
| `breakdown <EPIC>` | breaking an epic down | the epic is not discussed |
| `take <TASK>` | claiming a task | the task is not ready (⛔ ⚖️ ❓ ♻️), someone else has it, or the Definition of Ready is not met |
| `plan <TASK>` | writing code | a must-apply decision is not answered in **Decisions applied**, there is no plan, or an AC is in no plan step |
| `done <TASK>` | `status: done`, on the task branch before review | an AC has no evidence for its verify method, the plan or decision coverage fails, an architectural ruling is not a decision yet, or the task is stale |

`bosun check` applies the same rules to every task already started (`owner` set: warnings) or done (errors), so the base branch can never hold a done task without evidence.

## An epic file

`EPIC.md` holds the goal, scope, out of scope, exit criteria and, after `/bosun discuss`, the **Discussion**: one line per gray area, with its answer, who answered and when. Template: [`_templates/epic.md`](_templates/epic.md).

| Field | Meaning |
|---|---|
| `prefix` | Task ID prefix (`ORD`). The epic owns it. |
| `criteria_groups`, `modules` | The requirement groups it delivers (the first column of the criteria file), the modules it owns |
| `depends_on` | Epics whose work must exist first. `bosun epic` turns these into breakdown waves. |
| `discussed` | Date the gray areas were settled. Breakdown needs it. |
| `verified` | Date `VERIFICATION.md` passed |

## A task file

```
docs/delivery/epics/E05-orders/ORD-04-placement-transaction.md
```

The YAML header holds what the script reads. The body is for people. Template: [`_templates/task.md`](_templates/task.md).

| Field | Meaning |
|---|---|
| `kind` | `decision`, `spike`, `code`, `infra`, `test`, `ops`, `design` (config `vocab.kinds`) |
| `area` | `backend`, `frontend`, `infra`, `data`, `qa`, `product` (config `vocab.areas`): who can take it |
| `status` | `todo`, `done` or `dropped`. **Nothing else is stored.** The other states are computed. |
| `owner` | Set by `take` |
| `blocked_by` | Tasks that must be done first. `ORD-03#contract`: only that task's API contract must be merged. |
| `waits_on` | Decisions that change what is built. Blocks until decided. |
| `placeholders` | Decisions that are only parameters. Built with marked placeholder config. Never blocks. |
| `questions` | Open questions this task needs answered |
| `decisions` | Decided decisions this task applies |
| `settles` | For `decision` and `spike` tasks: the decisions this task settles. `next` shows who is working on a decision that holds work. |
| `decisions_synced` | When the task was last checked against its decisions |
| `related` | Linked, but not blocking |
| `contract` | `pending` or `merged`, for tasks that publish an API contract |
| `touches` | Modules it writes (`orders`), or only reads (`catalog:read`). When config `modules` lists the project's modules, only those names pass the check. |
| `produces`, `consumes` | What passes between tasks, as `kind:name`: `contract:orders.place`, `table:orders.orders`, `event:order.placed`, `job:…`, `config:…`, `lib:…`, `component:…`, `page:…`, `fixture:…`. One producer per artifact; a consumer has its producer in `blocked_by`. |
| `criteria`, `refs` | The requirement criteria it delivers, the architecture sections it builds (`01 §6 Request context`: file prefix, section number and title, so `bosun brief` can pull the text; the form is set in config `refs`) |

## Computed states

| State | When | Shown as |
|---|---|---|
| blocked | a task in `blocked_by` is not done (or its contract is not merged) | ⛔ |
| waits on a decision | a decision in `waits_on` is not decided | ⚖️ |
| needs clarification | an open question lists the task | ❓ |
| stale | a decision it relies on was superseded, or changed after `decisions_synced` | ♻️ |
| ready | none of the above | 🟢 |
| in progress | a `task/<ID>-…` branch or a draft PR exists | 🔨 |
| in review | a non-draft PR is open | 👀 |
| placeholders | `placeholders` is not empty (information only) | 🧩 |

The draft PR opened by `take` is the claim, so nobody else gets the task from `next`.

## Decisions a task must apply

`bosun show <TASK>` sorts the decisions into three tiers:

| Tier | Which | What the task does |
|---|---|---|
| **Must apply** | listed on the task, or decided with a `scope` naming a module the task writes | Answer each in **Decisions applied**: what it means here, or why it does not apply. The plan and done gates check this. |
| **Also in scope** | decided, and the scope meets the task only through a broad module (config `scope.broad`) or a `:read` module | Read it if the change touches it |
| **General** | decided with scope `all` | Rules for every task, read once |

## Plans and the ledger

Every `code`, `infra`, `test` and `ops` task gets a plan before code: `docs/delivery/epics/<E>/plans/<ID>.md`, committed on the task branch. Template: [`_templates/plan.md`](_templates/plan.md).

- `files` lists every file it creates or changes. `bosun conflicts` compares it with the plans, branch diffs and PRs of work in flight, so two people learn they share a file before they both change it.
- Steps are small and test first. Each step heading names the AC it proves (`### Step 2 · AC1, AC3 · …`); every AC is in some step.
- `## Ledger` records the build: one line per event (`bosun ledger <ID> --add …`) and **rulings**, the judgment calls the plan did not settle (`--ruling …`). A ruling that changes a module boundary, a table, a contract or a shared pattern is `--architectural`, and becomes a decision (`/bosun decide new`, then `--promote Rn --to <DECISION>`) before the task is done.

## Building with agents

The [orchestration guide](../../.claude/skills/bosun/references/orchestration.md) covers ticket intake, ownership, parallel checkouts and specialist selection. The main session coordinates agents from files. For an individual task, use the following roles.

| Agent | Reads | Ends with |
|---|---|---|
| `bosun-specialist` when needed | An unresolved question, relevant rules and callers | Evidence, suggested test and open decisions |
| `bosun-implementer` | `bosun brief` and the plan | `DONE`, `DONE_WITH_CONCERNS`, `NEEDS_CONTEXT` or `BLOCKED` |
| `bosun-reviewer` | `bosun review-pack` and the diff | `APPROVED`, or `CHANGES_REQUESTED` with blocking and minor findings |

For an approved agent build, follow the [build loop](../../.claude/skills/bosun/references/build.md). The implementer checks the task diff once for simplifications and avoidable work after tests pass. At least two independent review rounds follow, with fixes and rechecks within the caps in `.bosun/config.json`. The orchestrator records the refactor outcome and reviews in the ledger. The CLI checks AC evidence and plan coverage. Human review remains optional. Use `bosun-planner` for epic breakdown and `bosun-verifier` for a merged epic's exit criteria.

## Definition of Ready

- No ⛔, ⚖️, ❓ or ♻️.
- Every AC has a trace and a verify method, and passes the AC rules below.
- `touches` and `refs` (or `criteria`) are filled.
- It fits in one PR for one person. If not, split it first.
- Every **Must apply** decision is answered in **Decisions applied** (by the end of `take`).

## Definition of Done

- Every AC is ticked, with **evidence** its verify method accepts (below), from a command run for this change.
- The plan proves every AC. Architectural rulings are decisions.
- The cited requirement criteria pass everywhere they apply.
- Checks the requirements give to the server are enforced by the server, not only on screen.
- Copy, code and names follow the wording rules in config `language`, when the project has them.
- Migrations are backward compatible.
- If the design changed, the architecture docs changed in the same PR. If a decision was made, it is in `docs/decisions/`.
- Not stale.
- `status: done` is committed on the task branch, so the merge closes the task. The author merges once CI is green. Review by another developer is optional: ask for one when you want a second pair of eyes, for example on money, migrations or another person's module.

Add the project's own rules to this list.

## Acceptance criteria

```markdown
- [ ] **AC1** · 11.4 · integration
  Given an account with 500 available
  When a placement of 100 succeeds
  Then the order, its lines and a hold of 100 exist, and 400 is available
- [x] **AC2** · 11.6 · integration — Same request id, different body → `REQUEST_ID_REUSED`; nothing is saved.
  → test: packages/orders/test/place.test.ts "refuses a reused request id"
```

1. **One AC, one observable behaviour.** "And also" means two AC.
2. **A trace**: a requirement criterion (`11.5`, or a range `11.1-11.3`), a decision rule (`ADR-006/C1`), a form the project adds in config `requirements.traces`, or `own` for our own design choice.
3. **A verify method**: `unit`, `integration`, `e2e`, `contract`, `manual`, `review` or `doc`.
4. **Two forms.** Given / When / Then for behaviour with state. One line, "condition → observable result", for the simple cases.
5. **A negative case for every write path**: what is refused, and what stays unchanged.
6. **Say "server"** where the requirements make the server enforce it.
7. **No vague words**: correctly, properly, appropriate, fast, user-friendly, etc., as needed, should work, seamless, robust (config `vocab.vague`). `bosun check` flags them.
8. **AC numbers are stable.** A removed AC is struck through (`~~**AC3** …~~`), never renumbered. Tests and COVERAGE.md refer to them.
9. **Evidence at done**, one `→` line under the AC per proof:

   | Verify | Evidence |
   |---|---|
   | unit, integration, e2e, contract | `→ test: <path> "<test name>"`, or `→ ci: <link to the run>` |
   | manual | `→ manual: <what, where, who, date>` |
   | review | `→ review: PR #<n>` |
   | doc | `→ doc: <path>` |

## Decisions

One file per decision, in a folder per kind under `docs/decisions/`. Config `decisions.kinds` names the kinds, the ID patterns of each, and who answers a kind that is not the team's to decide. By default there is one kind, `engineering`, with IDs `ADR-nnn`. Template: [`_templates/decision.md`](_templates/decision.md).

- `status`: `open`, `proposed`, `decided`, `superseded`, `rejected`. Only `decided` is a spec.
- **Consequences** are numbered rules (`C1`, `C2`) that tasks cite.
- `scope` names the modules a decision constrains. `bosun show` uses it to find every decision a task must apply, including the ones decided in another epic or upstream.
- A decision is never rewritten. A new one `supersedes` it. Its tasks become stale until someone updates them.

Use `/bosun decide <ID>`: it checks the requirements first, writes the file, updates the architecture docs and carries the decision to every task it affects.

## Questions

A question is a missing fact, not a choice: what a provider returns, what a requirement sentence means. `ask` names who can answer it. `blocks` names the tasks it holds. `/bosun answer` records the answer and puts the fact in the doc that owns the topic, or turns it into a decision.

## Parallel breakdown

`/bosun breakdown --wave` plans every discussed epic of the next breakdown wave at once, one `bosun-planner` agent per epic:

- Each planner writes only into `.bosun/staging/<EPIC>/`, using the repo's own paths. `bosun check --staging` reads staged files on top of the repo.
- Shared IDs (decision tasks, questions, decisions) come from `bosun reserve <kind> [n] --for <EPIC>`, which locks, so two agents never get the same number. An epic's own prefix belongs to its one planner.
- Nothing reaches the repo until the person approves an epic's tasks; then `bosun stage-apply <EPIC>` moves them in (it refuses while that set has check errors).

## The Linear board

Optional: `bosun init --linear` adds the workflow, and config `linear.team` turns the sync on. Agents have read-only access by policy. The following describes the mirror for maintainers. Agents follow the [publishing rules](../../.claude/skills/bosun/references/orchestration.md#publishing).

Linear mirrors the plan for people who want a board: `node tools/bosun/bosun.ts sync linear`. It runs one way, repo → Linear, from the GitHub Action `.github/workflows/linear-sync.yml`, only on events that can move a card:

- a push to the base branch (a merge);
- a `task/` branch created or deleted (the claim);
- a pull request from a `task/` branch opened, reopened, closed, marked ready for review or turned back into a draft.

There is no schedule. The board catches up on the next of these events. To refresh it now, run the workflow by hand (Actions → Linear sync → Run workflow), or run `node tools/bosun/bosun.ts sync linear` locally.

**A local sync is guarded.** The sync computes the board from the checkout it runs in: the task files of the current branch (on a task branch, a task is `done` before its merge), the task branches as of the last fetch, and the pull requests `gh` lists. So outside GitHub Actions it refuses, and says why, unless the checkout is on the base branch, has no uncommitted changes in `docs/delivery/`, `docs/decisions/`, `.bosun/config.json` or `tools/bosun/`, is level with the remote base branch after a `git fetch --prune`, and `gh` is logged in. `--dry-run` writes nothing, so it runs from any checkout.

| Repo | Linear |
|---|---|
| Epic | Project `E06 · Catalog and stock levels`, with its goal, scope and exit criteria |
| Task | Issue `CAT-03 · …`, with its state, what it waits on, context, requirements and AC, and a link to the task file |
| Computed state | Backlog (waiting) · Todo (ready) · In Progress · In Review · Done · Canceled (dropped), set in config `linear.states` |
| Merge of the task PR | Done, because `/bosun done` commits `status: done` on the branch before review |
| `blocked_by` | A "blocks" relation (a merged contract edge is left out) |
| kind, area, flags, critical path | Labels `kind:*`, `area:*`, `blocked`, `waits on decision`, `needs an answer`, `stale`, `placeholders`, `critical path`; critical-path tasks get High priority |
| Owner or PR author | Assignee, through config `linear.users` (GitHub login → Linear email or name) |
| Open PR | A link in the issue's sidebar |

- **Change the repo, not the card.** What the sync owns (title, description, state, its labels, project, priority, order) is overwritten on the next run. Comments, extra labels and anything else added in Linear stay.
- Only issues with the sync label (config `linear.label`, `bosun` by default) are touched. An issue whose task left the repo moves to Canceled.
- The key comes from `LINEAR_API_KEY`: a repository secret for the Action, `.env` locally (git-ignored). `--dry-run` shows what would change, from any checkout.
- Don't turn on Linear's own GitHub status automation for this team: it would move cards by its own rules.

## The script

```bash
node tools/bosun/bosun.ts check          # format, links, cycles, AC rules, contracts, gates (exit 1 on errors)
node tools/bosun/bosun.ts next backend   # what to take next
node tools/bosun/bosun.ts show ORD-04    # state, decisions by tier, contracts, plan
node tools/bosun/bosun.ts gate take ORD-04
node tools/bosun/bosun.ts epic           # every epic, with breakdown waves; `epic E05` for one
node tools/bosun/bosun.ts conflicts      # work in flight that changes the same files
node tools/bosun/bosun.ts standup        # done, in flight, ready, changes, what needs attention
node tools/bosun/bosun.ts affected ADR-011   # tasks a decision touches
node tools/bosun/bosun.ts sync linear --dry-run   # what the Linear mirror would change
node tools/bosun/bosun.ts generate       # local BOARD, ROADMAP, COVERAGE, decisions index
node tools/bosun/bosun.ts                # every command
```

It needs Node 22.18 or later and nothing else. It reads open PRs with `gh` when available (`BOSUN_NO_GH=1` skips that). A SessionStart hook in `.claude/settings.json` runs `bosun session-start`, so each Claude Code session starts knowing the task of the current branch, the last ledger lines and what is ready.
