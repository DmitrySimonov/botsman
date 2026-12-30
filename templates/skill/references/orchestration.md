# Coordinating tasks

The main session tracks scope, records the user's approvals, assigns work and maintains the plan ledger and final report. A pod handles one delivery task. Use `botsman` below as shorthand for `node tools/botsman/botsman.mts`.

## Intake and dependencies

1. **Identify the request.** For a tracker issue (for example Linear), read its title and repo link to find the task ID. A tracker issue number and a task ID belong to separate sequences. For a batch, map each item and give its owner, dependency, next action and any shared files. Report missing or conflicting mappings. For advice, stop after reporting.
2. **Check the checkout.** Run `git status --short --branch`, `git worktree list` and `botsman config git`. Check the base against the remote. Use a current base checkout for scheduling. `botsman` reads task files from the checkout where it runs, so a producer branch can show work as done before it lands. Report stale refs or unavailable GitHub data.
3. **Check the graph.** `botsman next` also lists tasks that exist only on a branch: read such a task from its branch before planning work that might duplicate it. Use `botsman next [area]` for recommendations and `botsman show <ID>` for each candidate. Respect the computed order within the requested scope. Tracker priorities never waive a dependency. Only decided requirements and the task's explicit placeholders can enter the plan.
4. **Check the actual handoff.** A full dependency needs the producer to land. For `#contract`, confirm that the dependency cleared on the base and inspect the matching spec and generated client there. A done or dropped producer can clear the dependency even if its contract still says `pending`. Report missing artifacts and keep dependent implementation paused.
5. **Claim or resume.** For a new claim, run `botsman gate take <ID>` on the current base and follow [work.md](work.md). For existing work, the base can report “already in flight”. Check ownership, branch, checkout, open PR and `botsman show <ID>` on the assigned task branch. Keep its draft or ready state. Read the plan, ledger, current diff and local edits. Preserve untracked work and settings. Reuse an existing approval for the same plan. If someone else owns the branch, coordinate before touching it; a claim `botsman next` lists as idle is still theirs until the person asks for [`take --take-over`](work.md#take-task---take-over).

## Assign the work

- Sessions in one workspace share files. Give parallel implementation tasks separate checkouts and branches. Allow one writer at a time on each branch, including task and ledger edits.
- Run `botsman conflicts <ID>` after planning and again before concurrent edits. Zero known files means overlap is unknown. Check unpublished plans and local diffs too. Serialize competing changes to the same API, schema, migration order, generated client or route tree.
- Isolate ports, databases and caches, or serialize tests that reset shared state.

| Stage | Agent and responsibility |
|---|---|
| Epic breakdown | [botsman-planner](../../../agents/botsman-planner.md) works in its epic's staging area. Follow [breakdown.md](breakdown.md) for shared IDs. The main session writes individual task plans. |
| Architecture consultation | Send a specific unresolved architecture question to a read-only [botsman-specialist](../../../agents/botsman-specialist.md) using the table below. Fold its evidence into the plan. |
| Approved build and fixes | One [botsman-implementer](../../../agents/botsman-implementer.md) owns code, tests, the [refactor pass](build.md#refactor), AC evidence and fixes. |
| Each review round | Start a fresh [botsman-reviewer](../../../agents/botsman-reviewer.md) with the full diff and a regenerated review pack. A specialist consultation doesn't count as a review. |
| Competing candidates | Only in a [Regatta](regatta.md): [botsman-candidate](../../../agents/botsman-candidate.md) agents, each in its own worktree, or other coding agents of this computer that the script starts, and one [botsman-evaluator](../../../agents/botsman-evaluator.md). Neither writes to the task branch. |
| Merged epic | Use [botsman-verifier](../../../agents/botsman-verifier.md) on the base for [epic verification](verify.md). It writes only the verification report. |

### Choose the specialist focus

The rows are common areas, not a fixed list: use the ones the project has, and the project's own areas from CLAUDE.md. Pick only the relevant rows from `touches`, `produces`, `consumes` and the planned diff. Give reviewers the same checks. A focused task with clear requirements can go straight to the normal build and review loop.

| Area | Question to resolve before writing | Evidence to request |
|---|---|---|
| Identity and access | Where does the server enforce actor, audience, session lifetime and refusal rules? | Allowed and refused outcomes, absence of unintended sessions, separation of roles, revocation across consumers |
| HTTP and contracts | Which request and response shapes, shared errors and typed client do callers rely on? | Producer and consumer paths, the contract check, a call through the generated client |
| Core logic and data | Which module owns the write, lock and transaction? | Tests for rollback, concurrent retries and exact values where relevant, migration compatibility and database checks |
| User interface | What happens across navigation, errors and session changes? | Shared copy, keyboard focus, phone and desktop results, accessibility and cache isolation as applicable |
| Jobs, events and live updates | Who publishes and consumes each fact and what happens on retry or disconnect? | Transaction boundary, duplicate delivery, ordering and recovery tests |
| Infrastructure and configuration | Which stack, settings and services change? | Infrastructure tests, config validation, environment isolation and any outstanding live checks |

When two tasks describe the same flow from different sides, compare their AC before planning. Trace the contract between them and flag any missing decision. For journey evidence, distinguish a browser talking to the real API from a browser using mocked responses.

## Model selection

Read `botsman config models` before dispatch. Respect explicit overrides and keep an existing chat on its selected model.

| Assignment | Model key |
|---|---|
| Coordination and planning | `orchestrator`, `planner` |
| Implementation, tests, refactoring, fixes and verification, and every Regatta candidate | `implementer`, `verifier` |
| First review and any review after round two, and the Regatta evaluation | `reviewer` |
| Independent second review | `second_reviewer` |
| Unresolved architecture question | `specialist` |

- **Names.** Model names belong to the coding agent in use. A team that mixes agents keeps every key on `inherit`, or accepts that a name one agent does not know falls back to that agent's default; say so when it happens.
- **Values.** A key holds a model name, or `inherit` for the model of the current session. `models.effort`, when set, applies to every role.
- **Dispatch.** Pass the configured model when starting each agent. A role file's own `model:` line is used when the config says `inherit`. Give both reviewers the same `botsman-reviewer` role, and always use separate reviewers. Report any substitution.
- **Fallback.** Use `models.fallback` only when a configured model is unavailable or overloaded. Before reassigning a writer, confirm it stopped and check its diff and ledger. Report any switch or unavailable role. A failed check or review finding stays with the assigned agent.

## Dispatch and handoff

- Start agents from files without chat history. Pass the role path, task ID, exact checkout, branch, base and head revisions, brief or pack path, plan, assigned steps or question, allowed writes and expected report. Include relevant user constraints. Agents report to the orchestrator and do not delegate further or publish.
- On pause or completion, report task and branch, exact revision, completed AC and test results, skips, review rounds and dispositions, blockers and next action. Use the plan's ledger for durable progress. Regenerate ignored briefs and packs after a checkout change. Distinguish local results, published changes and merged work.

## Publishing

When the project mirrors its plan to Linear or to GitHub Issues, agents have read-only access to the mirror. Never edit mirrored issues, post comments on them, dispatch a mirror manually or run `botsman sync linear` or `botsman sync github` (`--dry-run` is allowed). Keep credentials and session data out of prompts, logs and evidence.

Only the orchestrator may publish. When the user requests `/botsman done <ID>`, the command authorizes the [handoff](work.md#done-task) after the checks pass. Push any outstanding task commits to the existing branch, refresh its PR description and mark a draft ready for review. This includes the automatic sync, when the project has the `linear-sync.yml` or `github-sync.yml` workflow. If the user asks for local work only or excludes automatic sync, respect that limit and report any pending steps.

The workflow reads the base branch and open task PRs. Pushing commits to an existing task branch leaves the card unchanged. Marking the draft ready moves it to **In Review**. Merging `status: done` into the base branch moves it to **Done**. Verify the handoff and report any failed or skipped sync.

Other publishing actions still need authorization, including their automatic effects. Check the workflow before creating or deleting a remote `task/` branch, changing a task PR's state or pushing to the base branch. A new task still needs its draft claim before build.

For each authorized PR, target the configured base and include its URL in the handoff. Leave merging to the person unless explicitly requested.
