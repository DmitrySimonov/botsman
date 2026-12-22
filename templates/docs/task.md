---
id: XXX-00
title: Short imperative title
epic: E00
kind: code              # decision | spike | code | infra | test | ops | design
area: backend           # backend | frontend | infra | data | qa | product
size: standard          # small | standard; a small task skips the plan and needs one review round
status: todo            # todo | done | dropped (other states are computed)
owner: null
contract: null          # pending | merged, only for tasks that publish an API contract
blocked_by: []          # task ids; ID#contract when only the contract is needed
waits_on: []            # decisions that block until decided
placeholders: []        # decisions that are parameters; never block
questions: []
decisions: []           # decided decisions this task applies
settles: []             # decision and spike tasks: the decisions this task settles
decisions_synced: null  # date the task was last checked against its decisions
related: []
touches: []             # modules it writes; name:read for read-only use
produces: []            # what other tasks use, as kind:name (contract:orders.place, table:orders.orders, event:…)
consumes: []            # what it uses from other tasks; each producer is in blocked_by
criteria: []            # requirement criteria it delivers
refs: []                # architecture sections, as "01 §6 Title"
---

# XXX-00 · Short imperative title

## Context
Why this task exists and what it unlocks, in two or three lines.

## Decisions applied
- **ID** What it means for this task. (Or: does not apply, because …)

## Requirements
- What must be built, and the rules it follows. Link the architecture; do not restate it.

## Out of scope
- What a reader might expect here but belongs to another task (name it).

## Acceptance criteria
- [ ] **AC1** · trace · verify — condition → observable result.
  (at done, the evidence goes under each AC: `→ test: path "test name"`, `→ review: PR #n`, …)

## Notes

## Log
- YYYY-MM-DD created
