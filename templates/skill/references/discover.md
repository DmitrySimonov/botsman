# /botsman discover

Find the epics. Run it once at the start, and again when the requirements or the design change a lot.

Projects differ in what they have written down. Use what exists; do not ask for documents the project does not keep.

Run `botsman intake` first. When it reports that nothing is written down about what to build, or that the requirements are unfinished, do [/botsman intake](intake.md) before going on: epics found without requirements are guesses.

## Read

1. `botsman config paths` and `botsman config requirements`: where this project keeps its requirements, criteria, design documents, decisions and delivery files.
2. The criteria, when the project has them (`botsman criteria`): every requirement criterion with its group. If the requirements changed, bring it up to date first.
3. The requirements documents themselves, for what the criteria file does not hold: general rules, outside services, open choices, launch checks.
4. The design documents in the architecture folder, when there are any: modules, processes, key flows, shared patterns, repository layout.
5. The decisions index (`botsman generate` builds it): what is open and what is decided.
6. Existing `docs/delivery/epics/*/EPIC.md`, if any.

### A project with few documents

The requirements document and the criteria come from [/botsman intake](intake.md); design documents are optional, and a task whose criteria are filled can leave `refs` empty. When the person declines an intake and only wants a place for bugs and chores, propose a backlog epic for one-off tasks (`ids.backlog_epic`) and stop there ([/botsman add](work.md#add-epic-title)).

Propose the backlog epic in any case, so one-off work has a place from the first day.

## Decide the epics

An epic is a slice of the product someone can name and see working, or a foundation that several slices need. It has:

- **one goal** a non-engineer understands;
- **the requirement groups** it delivers, when the project has a criteria file (every group belongs to exactly one epic; cross-cutting groups can sit in one reliability epic);
- **exit criteria**: two to five end-to-end checks, citing requirement criteria where there are any;
- **depends_on**: epics whose work must exist first. Keep this to real dependencies. Fewer edges means more parallel work.

Rules of thumb:

- Follow the module map (`botsman config modules`). An epic usually owns one to three modules. Split an epic that touches more than four.
- Put decisions and spikes that block many epics in their own epic, so they surface first in `next`. Name it in config `ids.decision_epic`.
- Put shared foundations (repository, CI, environments, shared patterns) in their own epic when they are real work. Most other epics depend on it.
- Keep the UI with the feature it belongs to, unless it is a shared foundation.
- Size the list to the work: a few epics for a feature set, ten to sixteen for a whole product. More is noise; fewer hides parallel work.

## One more epic

When the plan exists and one new slice of work appears, do not redo the list. Run `/botsman intake` first if the work is not in the requirements yet. Then:

1. Check that it is an epic and not a few tasks: it has its own goal a non-engineer understands. Work that serves an existing epic's goal goes there ([breakdown --more](breakdown.md#adding-to-an-epic-that-has-tasks), or [/botsman add](work.md#add-epic-title) for one task).
2. Propose in one table row: title, task prefix, requirement groups, modules, depends_on, goal. Check `botsman intake` for criteria groups that have no epic yet: they usually belong to this one.
3. On a yes: `botsman epic add "Title" [--prefix XXX] [--depends-on E01,E02] [--groups 3,4] [--modules a,b]`. It takes the next free epic ID, also counting epics on unmerged branches, and refuses a prefix or a criteria group another epic owns. Never pick an epic ID by hand.
4. Fill in Goal, Scope, Out of scope and Exit criteria in the new `EPIC.md` and show it. Add the new epic to `depends_on` of an existing epic only when that epic's unstarted tasks truly need it.
5. `botsman check`, then `/botsman discuss <EPIC>` and `/botsman breakdown <EPIC>` as for any epic.

## Output

1. Show a table: ID, title, prefix, requirement groups, modules, depends_on, one-line goal. Then the epic dependency graph as Mermaid. Then any requirement group with no epic (there must be none).
2. On a yes, create each epic with `botsman epic add "Title" --prefix XXX [--depends-on …] [--groups …] [--modules …]`, in dependency order so `--depends-on` can name the earlier ones, and fill in the body of each `EPIC.md`. Write the config changes the person agreed to. Do not create tasks here.
3. Run `botsman check` and `botsman generate`. With a criteria file, COVERAGE.md now shows every criterion as a gap, grouped by epic. That is the to-do list for `breakdown`.
4. Run `botsman epic`: it shows the breakdown waves (an epic is planned after the epics it depends on). Suggest starting with wave 1: `/botsman discuss` each of its epics, then `/botsman breakdown --wave`.
