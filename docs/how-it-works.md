# How botsman works

```mermaid
flowchart LR
  DI["/botsman discuss E<br/>gray areas settled"] --> B["/botsman breakdown<br/>planners in parallel, staged, applied on a yes"]
  B --> N["/botsman next"]
  N --> T["/botsman take ID<br/>gate, decisions, branch, draft PR, plan"]
  T --> W["code by hand,<br/>or /botsman build ID"]
  W --> D["/botsman done ID<br/>evidence, gate, status done"]
  D --> R["PR reviewed and merged<br/>the merge closes the task"]
  R --> N
  R -. "last task of the epic" .-> V["/botsman verify E"]
```

- **Epics and tasks are files.** One folder per epic, one Markdown file per task, with a YAML header the script reads: what blocks it, which decisions it waits on, which modules it touches, what it produces and consumes.
- **A task stores only `todo`, `done` or `dropped`.** Blocked, ready, waiting on a decision, stale, in progress and in review are computed from the links, the branches and the pull requests.
- **Decisions are files too**, with numbered consequences that tasks cite (`ADR-006/C1`). Only a decided decision is a spec. A task that needs an open one waits, or builds with marked placeholders.
- **Every acceptance criterion has a trace and a verify method**, and at `done` an evidence line under it.
- **Four gates**: no breakdown before a discussion, no claim on a task that is not ready, no code before an approved plan that covers every criterion, no `done` without evidence.
- **A short lane for small work.** A task with `size: small` skips the plan and the agent pod and gets one review round; the evidence gate stays. `/botsman add` puts a bug or a chore into a backlog epic without a breakdown.
- **A board without a server.** `botsman board` writes one HTML page: tasks in columns by computed state, filters, and an inbox of what waits on which person. `botsman inbox` prints the same list in the terminal.
- **Claims do not rot.** A claim with no activity for a week shows up as idle in `next` and `standup`, and can be taken over on the same branch once its holder agrees.
- **The build loop**: an implementer works the plan test first, one commit per step, and keeps a ledger in the plan file. Fresh reviewers check the diff against a generated review pack, within the round limits in the config. Judgment calls become rulings; architectural ones become decisions before the task is done.

- **An approval belongs to a version.** `botsman approve` records who said yes to a plan, when and in which words, with a hash of the plan and the task text. When either changes, the yes no longer counts.
- **Regatta, when a task has several good solutions.** `/botsman regatta ID` replaces the implement step: several agents build the task from one commit, each in its own worktree with its own database and ports. The script, not the agents, checks each commit against the same tests, which first had to behave on the baseline as the plan said. An evaluator that does not know who wrote what compares those that pass. The result is a winner, a tie or nobody, and a person chooses. The chosen commits land on the one task branch in a single step, and the normal review rounds and gates follow.
- **More than one kind of agent.** The candidates can come from different programs on your computer, such as Claude Code and Codex, with the models you pick. The script starts each in a closed copy, stops it in time and makes the commit. A first check in an empty folder shows whether the program really stays inside.
- **Ideas before a plan.** When nobody knows the way yet, `/botsman regatta ideas ID` gives several agents the problem without a solution. Each tries its idea in a small experiment, and you choose from at most three.
- **Checks nobody can build for.** A plan can have checks the candidates know about and do not see, and a comparison of old and new answers for the same inputs.

The full description, with the file formats, is in [`templates/docs/README.md`](../templates/docs/README.md), which `init` copies into the project.

## Compared with other tools

How it compares, as we read the other projects' documentation in December 2026 (corrections are welcome):

| | Backlog with dependencies | Where state lives | Claiming a task | Gates | Agent build and review |
|---|---|---|---|---|---|
| **botsman** | Epics and tasks, whole scope | Computed from files, branches and pull requests | Branch and draft pull request | Four, enforced by the script | Implementer, two or more fresh reviewers, epic verifier |
| GSD | Phases of one milestone | Written to state files | — | Verification step per phase | Yes, in waves |
| Superpowers | One plan at a time | Plan files | — | Skill discipline | Yes, per task |
| Backlog.md | Tasks with dependencies | Status stored in each file | Assignee field | Definition-of-Done check | — |
| beads | Dependency graph | A Dolt database | Atomic claim | — | — |
