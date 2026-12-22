# /bosun discover

Find the epics from the documents. Run it once at the start, and again when the requirements or the architecture change a lot.

## Read

1. The criteria file (`bosun config paths.criteria`), when the project has one: every requirement criterion with its group. If the requirements changed, bring it up to date first.
2. The requirements documents themselves for what the criteria file does not hold: general rules, statuses, outside services, open decisions, launch checks.
3. `docs/architecture/README.md` (status of the plan, stack, T table), `01-system-architecture.md` §3 processes, §4 modules, §5 flows, §6 patterns, §7 repository layout.
4. `docs/decisions/` index (`bosun generate` builds it) — what is open and what is decided.
5. Existing `docs/delivery/epics/*/EPIC.md`, if any.

## Decide the epics

An epic is a slice of the product someone can name and see working, or a foundation that several slices need. It has:

- **one goal** a non-engineer understands;
- **a set of requirement groups** it delivers (every group belongs to exactly one epic; launch checks and cross-cutting groups can sit in a reliability epic);
- **exit criteria**: two to five end-to-end checks, citing requirement criteria;
- **depends_on**: epics whose work must exist first. Keep this to real dependencies. Fewer edges means more parallel work.

Rules of thumb:

- Follow the module map of the architecture (`bosun config modules`). An epic usually owns one to three modules. Split an epic that touches more than four.
- Put engineering decisions and spikes that block many epics in their own epic, so they surface first in `next`. Name it in config `ids.decision_epic`.
- Put the platform (repository, CI, environments, database foundations, shared patterns) in its own epic. Most other epics depend on it.
- Keep the UI with the feature it belongs to, unless it is a shared foundation (design system, app shell).
- Aim for 10–16 epics. More is noise; fewer hides parallel work.

## Output

1. Show a table: ID, title, prefix, requirement groups, modules, depends_on, one-line goal. Then the epic dependency graph as Mermaid. Then any requirement group with no epic (there must be none).
2. On a yes, write `docs/delivery/epics/<ID>-<slug>/EPIC.md` from `docs/delivery/_templates/epic.md` for each epic. Do not create tasks here.
3. Run `bosun check` and `bosun generate`. COVERAGE.md now shows every criterion as a gap, grouped by epic. That is the to-do list for `breakdown`.
4. Run `bosun epic`: it shows the breakdown waves (an epic is planned after the epics it depends on). Suggest starting with wave 1: `/bosun discuss` each of its epics, then `/bosun breakdown --wave`.
