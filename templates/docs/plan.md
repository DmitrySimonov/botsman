---
task: XXX-00
files: []               # every file this plan creates or changes; a path ending in / covers a folder. `botsman conflicts` reads it.
---

# Plan · XXX-00 · Short imperative title

**Goal:** one sentence: what exists when the plan is done.
**Approach:** two or three sentences: how, and which existing code it builds on.
**Brief:** `node tools/botsman/botsman.mts brief XXX-00` writes everything this plan relies on to `.botsman/work/XXX-00/brief.md`.

## Steps

Each step is one commit, a few minutes of work. The heading names the AC it proves; every AC is proved by some step. Test first: write the failing test, run it and see it fail, write the code, run it and see it pass, commit.

### Step 1 · AC1 · Short title
- **Files:** `path/to/file.ts` (create), `path/to/other.ts` (modify)
- **Test:** what the failing test asserts, in `path/to/file.test.ts`
- **Code:** what changes, naming the functions and types
- **Run:** `npm test path/to/file.test.ts` → fails with …, then passes

### Step 2 · AC2, AC3 · Short title
- …

## Risks
- What could make a step not fit the code, and what to do then.

## Ledger
Written during the build with `botsman ledger XXX-00 --add …` and `--ruling …`. A ruling is a judgment call the plan did not settle; an architectural one becomes a decision before done.
