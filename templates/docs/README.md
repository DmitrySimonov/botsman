# Delivery

The tasks live in [`epics/`](epics/). Use the [botsman skill](../../.claude/skills/botsman/SKILL.md) in Claude Code (`/botsman next`). It runs `node tools/botsman/botsman.mts` for everything that can be computed.

**No sprints or estimates in the repo.** External priorities can narrow the selection. The task graph determines readiness.

## Where things live

| Folder | Holds | Written by |
|---|---|---|
| the requirements documents | The inputs | whoever owns the product |
| `docs/architecture/` | **What** we build: the spec | people, through PRs |
| `docs/decisions/` | **Why**: one file per decision, with its history | people, `/botsman decide` |
| `docs/delivery/epics/<E>/` | **The work**: `EPIC.md`, one file per task, `plans/<ID>.md` per taken task, `VERIFICATION.md` when verified | people, `/botsman` |
| `docs/delivery/questions/` | Facts we are waiting for | people, `/botsman ask` |
| `docs/delivery/_templates/` | Templates for the files above | — |
| `docs/delivery/sources/requirements.md` | Optional. What is to be built and why, written by `/botsman intake` from an interview (config `paths.requirements`). A project with its own requirements documents does not need it. | people, `/botsman intake` |
| `docs/delivery/sources/criteria.tsv` | Optional. Requirement criteria for the coverage check: tab-separated group, part, group title, criterion ID, text (config `paths.criteria`). `botsman criteria add` appends to it with the next free IDs. | people, `botsman criteria add` |
| `.botsman/config.json` | Folders, ID formats, decision kinds, modules, wording rules, gates, models per agent role, review caps | people |
| `.claude/agents/botsman-*.md` | Agent roles, used through the [orchestration guide](../../.claude/skills/botsman/references/orchestration.md) | people |
| `BOARD.md`, `ROADMAP.md`, `COVERAGE.md`, `docs/decisions/README.md` | Summaries | `botsman generate`, **local only**, in `.gitignore` |
| `.botsman/work/board.html` | The board as one page: columns by state, filters, and what waits on a person | `botsman board`, **local only**; `botsman board --serve` serves it on this machine and reads the plan on every load |
| `.botsman/work/`, `.botsman/staging/` | Agent briefs, review packs, staged breakdowns | `botsman`, **local only**, in `.gitignore` |

## The loop

```mermaid
flowchart LR
  DI["/botsman discuss E<br/>gray areas settled"] --> B["/botsman breakdown<br/>planners in parallel, staged, applied on a yes"]
  B --> N["/botsman next"]
  N --> T["/botsman take ID<br/>gate, decisions, branch, draft PR, plan"]
  T --> W["code by hand,<br/>or /botsman build ID"]
  W --> D["/botsman done ID<br/>on the branch: evidence, gate, status done"]
  D --> R["PR ready, reviewed, merged<br/>the merge closes the task"]
  R --> N
  R -. "last task of the epic" .-> V["/botsman verify E<br/>exit criteria, gaps"]
  W -. "new work found" .-> NEW["new task, with its blockers"]
  W -. "missing fact or a choice" .-> Q["/botsman ask · /botsman decide"]
```

A task found outside a breakdown (a bug, a chore, a follow-up) is added with `/botsman add`: into its epic, or into the backlog epic named in config `ids.backlog_epic`, which needs no discussion.

`next` ranks ready tasks only by the graph: first the longest chain of work behind a task, then how many tasks it frees, with a contract-first hint, and tasks whose modules someone is already changing go last. It shows 3–5, with the reason. You pick.

## Gates

Each step has a gate. `botsman gate <step> <ID>` prints what passes and what fails and exits 1 on a failure. The skill does not go past a failed gate unless a person says so. Gates can be turned off one by one in `.botsman/config.json`; all are on by default.

| Gate | Before | Fails when |
|---|---|---|
| `breakdown <EPIC>` | breaking an epic down | the epic is not discussed |
| `take <TASK>` | claiming a task | the task is not ready (⛔ ⚖️ ❓ ♻️), someone else has it (`--take-over` passes this once the holder agreed), or the Definition of Ready is not met |
| `plan <TASK>` | writing code | a must-apply decision is not answered in **Decisions applied**, there is no plan, or an AC is in no plan step. A `size: small` task needs no plan. |
| `done <TASK>` | `status: done`, on the task branch before review | an AC has no evidence for its verify method, the plan or decision coverage fails, an architectural ruling is not a decision yet, or the task is stale |

`botsman check` applies the same rules to every task already started (`owner` set: warnings) or done (errors), so the base branch can never hold a done task without evidence.

## An epic file

`EPIC.md` holds the goal, scope, out of scope, exit criteria and, after `/botsman discuss`, the **Discussion**: one line per gray area, with its answer, who answered and when. Template: [`_templates/epic.md`](_templates/epic.md).

| Field | Meaning |
|---|---|
| `prefix` | Task ID prefix (`ORD`). The epic owns it. |
| `criteria_groups`, `modules` | The requirement groups it delivers (the first column of the criteria file), the modules it owns |
| `depends_on` | Epics whose work must exist first. `botsman epic` turns these into breakdown waves. |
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
| `size` | `standard` (the default) or `small`. A small task skips the plan and needs fewer review rounds (config `small`); it has at most `small.max_ac` AC and no contract. |
| `contract` | `pending` or `merged`, for tasks that publish an API contract |
| `touches` | Modules it writes (`orders`), or only reads (`catalog:read`). When config `modules` lists the project's modules, only those names pass the check. |
| `produces`, `consumes` | What passes between tasks, as `kind:name`: `contract:orders.place`, `table:orders.orders`, `event:order.placed`, `job:…`, `config:…`, `lib:…`, `component:…`, `page:…`, `fixture:…`. One producer per artifact; a consumer has its producer in `blocked_by`. |
| `criteria`, `refs` | The requirement criteria it delivers, the architecture sections it builds (`01 §6 Request context`: file prefix, section number and title, so `botsman brief` can pull the text; the form is set in config `refs`) |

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

The draft PR opened by `take` is the claim, so nobody else gets the task from `next`. A claim with no commit and no pull request activity for config `claims.stale_days` days (7 by default) is **idle**: `next`, `standup` and the session start list it. It still belongs to its holder; with their agreement, `/botsman take <TASK> --take-over` continues the work on the same branch.

## Decisions a task must apply

`botsman show <TASK>` sorts the decisions into three tiers:

| Tier | Which | What the task does |
|---|---|---|
| **Must apply** | listed on the task, or decided with a `scope` naming a module the task writes | Answer each in **Decisions applied**: what it means here, or why it does not apply. The plan and done gates check this. |
| **Also in scope** | decided, and the scope meets the task only through a broad module (config `scope.broad`) or a `:read` module | Read it if the change touches it |
| **General** | decided with scope `all` | Rules for every task, read once |

## Plans and the ledger

Every `code`, `infra`, `test` and `ops` task of `size: standard` gets a plan before code (a small one does not; `botsman show <TASK>` prints the lane): `docs/delivery/epics/<E>/plans/<ID>.md`, committed on the task branch. Template: [`_templates/plan.md`](_templates/plan.md).

- `files` lists every file it creates or changes. `botsman conflicts` compares it with the plans, branch diffs and PRs of work in flight, so two people learn they share a file before they both change it.
- Steps are small and test first. Each step heading names the AC it proves (`### Step 2 · AC1, AC3 · …`); every AC is in some step.
- A committed plan is not an approved one. `botsman approve <ID> --by … --words …` writes the person's yes into the ledger, with a hash of the plan and of the task text. The hash leaves out what a build writes by itself (ledger entries, ticks, evidence, status, owner, contract, `decisions_synced`, log). After any other change the yes no longer counts, and `gate plan` says so.
- `## Regatta`, optional, says how several candidates for this task are compared: what is open and fixed, the shared tests with what they do on the baseline, what the evaluator judges, a metric. The lines are described in the [regatta guide](../../.claude/skills/botsman/references/regatta.md).
- `## Ledger` records the build: one line per event (`botsman ledger <ID> --add …`) and **rulings**, the judgment calls the plan did not settle (`--ruling …`). A ruling that changes a module boundary, a table, a contract or a shared pattern is `--architectural`, and becomes a decision (`/botsman decide new`, then `--promote Rn --to <DECISION>`) before the task is done.

## Building with agents

The [orchestration guide](../../.claude/skills/botsman/references/orchestration.md) covers ticket intake, ownership, parallel checkouts and specialist selection. The main session coordinates agents from files. For an individual task, use the following roles.

| Agent | Reads | Ends with |
|---|---|---|
| `botsman-specialist` when needed | An unresolved question, relevant rules and callers | Evidence, suggested test and open decisions |
| `botsman-implementer` | `botsman brief` and the plan | `DONE`, `DONE_WITH_CONCERNS`, `NEEDS_CONTEXT` or `BLOCKED` |
| `botsman-reviewer` | `botsman review-pack` and the diff | `APPROVED`, or `CHANGES_REQUESTED` with blocking and minor findings |
| `botsman-candidate`, only in a Regatta | Its card, the brief and the plan | A commit in its own worktree, and a report |
| `botsman-evaluator`, only in a Regatta | The evaluation pack and every diff | `WINNER`, `TIE` or `NO_WINNER`, with reasons |

For an approved agent build, follow the [build loop](../../.claude/skills/botsman/references/build.md). The implementer checks the task diff once for simplifications and avoidable work after tests pass. With config `build.mode` set to `inline`, the main session implements the plan itself under the implementer's rules, and the reviews stay with fresh agents. At least two independent review rounds follow (config `build.min_reviews`), with fixes and rechecks within the caps in `.botsman/config.json`. A small task is built in the main session without a pod and gets one review round (config `small.min_reviews`). The orchestrator records the refactor outcome and reviews in the ledger. The CLI checks AC evidence and plan coverage. Human review remains optional. Use `botsman-planner` for epic breakdown and `botsman-verifier` for a merged epic's exit criteria.

For a task with several reasonable solutions, `/botsman regatta <ID>` lets two or more agents build it from the same commit. The script checks every result the same way, an evaluator compares the ones that pass, and the person chooses. The chosen commits go onto the one task branch, and the review rounds, the gates and `done` follow as usual.

## Definition of Ready

- No ⛔, ⚖️, ❓ or ♻️.
- Every AC has a trace and a verify method, and passes the AC rules below.
- `touches` and `refs` (or `criteria`) are filled. A small task, or one in the backlog epic, may have neither `refs` nor `criteria`.
- It fits in one PR for one person. If not, split it first.
- Every **Must apply** decision is answered in **Decisions applied** (by the end of `take`).

## Definition of Done

- Every AC is ticked, with **evidence** its verify method accepts (below), from a command run for this change.
- The plan proves every AC, when the task needs one. Architectural rulings are decisions.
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
7. **No vague words**: correctly, properly, appropriate, fast, user-friendly, etc., as needed, should work, seamless, robust (config `vocab.vague`). `botsman check` flags them.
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
- `scope` names the modules a decision constrains. `botsman show` uses it to find every decision a task must apply, including the ones decided in another epic or upstream.
- A decision is never rewritten. A new one `supersedes` it. Its tasks become stale until someone updates them.

Use `/botsman decide <ID>`: it checks the requirements first, writes the file, updates the architecture docs and carries the decision to every task it affects.

## Questions

A question is a missing fact, not a choice: what a provider returns, what a requirement sentence means. `ask` names who can answer it. `blocks` names the tasks it holds. `/botsman answer` records the answer and puts the fact in the doc that owns the topic, or turns it into a decision.

## Parallel breakdown

`/botsman breakdown --wave` plans every discussed epic of the next breakdown wave at once, one `botsman-planner` agent per epic:

- Each planner writes only into `.botsman/staging/<EPIC>/`, using the repo's own paths. `botsman check --staging` reads staged files on top of the repo.
- Shared IDs (decision tasks, questions, decisions) come from `botsman reserve <kind> [n] --for <EPIC>`, which locks, so two agents never get the same number. An epic's own prefix belongs to its one planner.
- Nothing reaches the repo until the person approves an epic's tasks; then `botsman stage-apply <EPIC>` moves them in (it refuses while that set has check errors).

## Seeing the work

- `botsman board` writes one HTML page with the tasks in columns (waiting, ready, in progress, in review, done), filters by epic and area, and the inbox. `botsman board --serve` serves it on `127.0.0.1` and reads the plan on every load.
- `botsman inbox [who]` lists what waits on a person: open questions by who can answer, open decisions that hold work, pull requests waiting for review, idle claims, epics to verify, staged breakdowns.
- Task files are read from the checkout the script runs in. A task added on a branch that is not merged yet is not in the plan here, but its ID is counted (`next-id` and `add` never hand it out again) and `next` names it under "only on a branch". `show` says when a task is already done on its own branch and waits for the merge.
- `botsman evidence <EPIC|TASK>` lists the test files that finished work gave as evidence; with `--run` and config `verify.test_command` (for example `"npm test -- {file}"`) it runs each again. Epic verification uses it to catch later work breaking earlier work.

## GitHub Issues

Optional: `botsman init --github` adds `.github/workflows/github-sync.yml`, and config `"github": { "issues": true }` turns the mirror on. `node tools/botsman/botsman.mts sync github` runs one way, repo → issues, through `gh`, on the same events as the Linear mirror and with the same guard on local runs. `--dry-run` lists what would change.

| Repo | GitHub |
|---|---|
| Task | Issue `ORD-04 · …` with its state, what it waits on, context, requirements and AC, and a link to the task file |
| Epic | Label `epic:E05` |
| Computed state | Label `state:waiting`, `state:ready`, `state:in progress`, `state:in review`, `state:done`, `state:dropped` |
| `done` or `dropped` | The issue is closed (completed, or not planned) |

The sync owns the title, the body, its own labels and open or closed. Comments and other labels stay. Only issues carrying the sync label (config `github.label`) and the sync's marker in the body are touched; an issue whose task left the repo is closed. It does not set assignees and does not manage a GitHub Project: add the issues to a project with the project's own "auto-add by label" workflow.

## The Linear board

Optional: `botsman init --linear` adds the workflow, and config `linear.team` turns the sync on. Agents have read-only access by policy. The following describes the mirror for maintainers. Agents follow the [publishing rules](../../.claude/skills/botsman/references/orchestration.md#publishing).

Linear mirrors the plan for people who want a board: `node tools/botsman/botsman.mts sync linear`. It runs one way, repo → Linear, from the GitHub Action `.github/workflows/linear-sync.yml`, only on events that can move a card:

- a push to the base branch (a merge);
- a `task/` branch created or deleted (the claim);
- a pull request from a `task/` branch opened, reopened, closed, marked ready for review or turned back into a draft.

There is no schedule. The board catches up on the next of these events. To refresh it now, run the workflow by hand (Actions → Linear sync → Run workflow), or run `node tools/botsman/botsman.mts sync linear` locally.

**A local sync is guarded.** The sync computes the board from the checkout it runs in: the task files of the current branch (on a task branch, a task is `done` before its merge), the task branches as of the last fetch, and the pull requests `gh` lists. So outside GitHub Actions it refuses, and says why, unless the checkout is on the base branch, has no uncommitted changes in `docs/delivery/`, `docs/decisions/`, `.botsman/config.json` or `tools/botsman/`, is level with the remote base branch after a `git fetch --prune`, and `gh` is logged in. `--dry-run` writes nothing, so it runs from any checkout.

| Repo | Linear |
|---|---|
| Epic | Project `E06 · Catalog and stock levels`, with its goal, scope and exit criteria |
| Task | Issue `CAT-03 · …`, with its state, what it waits on, context, requirements and AC, and a link to the task file |
| Computed state | Backlog (waiting) · Todo (ready) · In Progress · In Review · Done · Canceled (dropped), set in config `linear.states` |
| Merge of the task PR | Done, because `/botsman done` commits `status: done` on the branch before review |
| `blocked_by` | A "blocks" relation (a merged contract edge is left out) |
| kind, area, flags, critical path | Labels `kind:*`, `area:*`, `blocked`, `waits on decision`, `needs an answer`, `stale`, `placeholders`, `critical path`; critical-path tasks get High priority |
| Owner or PR author | Assignee, through config `linear.users` (GitHub login → Linear email or name) |
| Open PR | A link in the issue's sidebar |

- **Change the repo, not the card.** What the sync owns (title, description, state, its labels, project, priority, order) is overwritten on the next run. Comments, extra labels and anything else added in Linear stay.
- Only issues with the sync label (config `linear.label`, `botsman` by default) are touched. An issue whose task left the repo moves to Canceled.
- The key comes from `LINEAR_API_KEY`: a repository secret for the Action, `.env` locally (git-ignored). `--dry-run` shows what would change, from any checkout.
- Don't turn on Linear's own GitHub status automation for this team: it would move cards by its own rules.

## The script

```bash
node tools/botsman/botsman.mts check          # format, links, cycles, AC rules, contracts, gates (exit 1 on errors)
node tools/botsman/botsman.mts next backend   # what to take next
node tools/botsman/botsman.mts show ORD-04    # state, decisions by tier, contracts, plan
node tools/botsman/botsman.mts gate take ORD-04
node tools/botsman/botsman.mts epic           # every epic, with breakdown waves; `epic E05` for one
node tools/botsman/botsman.mts conflicts      # work in flight that changes the same files
node tools/botsman/botsman.mts standup        # done, in flight, ready, changes, what needs attention
node tools/botsman/botsman.mts affected ADR-011   # tasks a decision touches
node tools/botsman/botsman.mts sync linear --dry-run   # what the Linear mirror would change
node tools/botsman/botsman.mts generate       # local BOARD, ROADMAP, COVERAGE, decisions index
node tools/botsman/botsman.mts                # every command
```

It needs Node 22.18 or later and nothing else. It reads open PRs with `gh` when available (`BOTSMAN_NO_GH=1` skips that). A SessionStart hook in `.claude/settings.json` runs `botsman session-start`, so each Claude Code session starts knowing the task of the current branch, the last ledger lines and what is ready.
