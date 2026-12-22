# /botsman discuss <EPIC>

Settle an epic's gray areas with the person before anyone breaks it down. A gray area is a point where two careful planners, reading the same documents, would cut different tasks or write different AC. Breakdown is blocked until this is done (`botsman gate breakdown`).

## Read

- `botsman epic <EPIC>`: tasks, exit criteria, requirement criteria of its groups, open decisions in its modules.
- `botsman brief <EPIC>`, then `.botsman/work/<EPIC>/brief.md`: the epic, every requirement criterion it must trace, the decisions in its modules, and the tasks in the epics it depends on.
- The requirement groups themselves and the architecture sections for its modules.

## Find the gray areas

Look for these, in this order. Skip anything a decided decision or the architecture already answers: cite it instead of asking.

1. **Requirement sentences that read two ways.** Quote the sentence and give both readings.
2. **Choices the documents leave open** that change the task cut or the AC: what the first version includes, what is manual at launch, which screens exist.
3. **Open or proposed decisions in the epic's modules.** For each: does this epic wait on it (`waits_on`), build around it (`placeholders`), or does it not touch this epic?
4. **Edges with other epics.** What this epic consumes from upstream epics and what it must produce for downstream ones (`produces` / `consumes`). Name the artifact.
5. **Facts nobody here knows** (a provider's behaviour, a legal rule). These become questions, not gray areas.

## Ask

- Ask in batches of at most four, each with the options and your recommendation first. Use the agent's question tool when it has one; otherwise ask in plain text, numbered.
- A question that belongs to someone else (a decision kind with `answered_by`, or a rule in CLAUDE.md) is theirs. Record the developer's answer as **proposed** and say whom it waits on, unless the developer says that person already answered.
- A choice between real options that other epics will also feel is a decision: run `/botsman decide` for it (or note it to run after this step).
- A missing fact is a question: `/botsman ask`.
- Stop when the remaining doubts would not change the task cut or any AC.

## Write

1. Show the Discussion section you will write, and wait for a yes.
2. In `EPIC.md`, under `## Discussion`, one entry per gray area:

   ```markdown
   - **G1** Does the first version include gift purchases? → No; gifts are a later epic. (developer, 2026-12-07)
   - **G2** Who sees a refused checkout reason? → The customer sees the generic text from 5.4; staff see the provider code. (developer, 2026-12-07; proposed, waits on the product owner)
   - **G3** Leader lock: Postgres advisory lock or a lease row? → See ADR-049. (decision)
   ```

   Each entry: the question, the answer, who answered, the date. Link a decision or question when the answer became one.
3. Set `discussed: <today>` in the EPIC.md frontmatter. Update **Scope**, **Out of scope** and **Exit criteria** if the answers changed them.
4. Run `botsman check` and `botsman gate breakdown <EPIC>`.

## Several epics

`/botsman breakdown --wave` discusses every epic of the next wave first, one after another, then plans them in parallel. Discuss each one fully. Do not batch gray areas from different epics into one question.
