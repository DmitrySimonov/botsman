# /botsman intake

Get what is to be built out of the person's head and into the repository: a requirements document, numbered criteria the tasks trace to, and, for a new project, a first sketch of the architecture. Run it when a project has no requirements written down, and again when a new stretch of work starts that the documents do not cover.

It ends where [/botsman discover](discover.md) begins. It writes no epics and no tasks.

## 0. See what exists

1. `botsman intake`: which of the three pieces exist, which sections are empty, and the next step. When it says the intake is complete or the requirements are ready for the epics, say so and stop, unless the person came with new work.
2. Read what the project already says about itself: the README, any notes or briefs the person points to, issues they name. Do not ask what is written there.
3. If there is code, map it before asking anything: top-level modules, entry points, the test and build commands, what is half-built. One read-only exploring agent is enough for a large repository.

Then tell the person in two or three lines what you found and what you will ask about. Match the depth to the work: a feature set on an existing product needs ten minutes and one round per topic; a new product needs all of it.

## 1. The interview

Ask in rounds, one topic per round, at most four questions in a round. Use the agent's question tool, when it has one, for answers that are a choice, and plain text when they are a story.

| Round | Find out | A good answer looks like |
|---|---|---|
| Problem | What is wrong or missing today, for whom, what it costs them. What made it urgent now. | A situation, not a feature: "support re-types every order from email" |
| Users | The kinds of user, what each comes to do, which one matters most | Roles with a job, not "everyone" |
| Scenarios | What a user does from start to finish, most important first. What happens when it goes wrong. | Steps someone could act out |
| Edges of scope | What this stretch of work delivers and what it leaves out. What already exists that it must not break. | A list of "not now" items with a reason |
| Constraints | The stack or the freedom to choose it, outside services, data that exists, law, money, dates, who builds it | Each with where it comes from |
| Done | How they will know it worked | Something to do, see or measure |

How to ask:

- **Start from their words.** The first question is open: what they want to exist that does not. Follow what they say before you go down the table.
- **Offer, do not interrogate.** When the person is unsure, give two or three concrete options with your recommendation and why. A person corrects a proposal faster than they fill a blank.
- **Ask for an example** whenever an answer is abstract ("fast", "simple", "like Notion").
- **Play it back.** After each round, state what you understood in a few lines and let them correct it.
- **Do not ask how to build it.** Technology choices come up in step 5, and only the ones the person cares about.
- **An unknown is a result.** When nobody can answer, write it under Open points with who could. Do not push for a guess, and do not invent an answer.
- **Stop when the answers repeat.** Skip a round the README or the code already answered.

### Research, only when asked

If a round turns on facts outside the project (what a regulation requires, what an outside service can do, how similar products solve it), offer to look it up. On a yes, send one agent per question with web access and ask for sources. Put what holds up into Constraints, with the link. Research never decides scope: it informs the person, who decides.

## 2. Write the requirements

1. `botsman intake --scaffold` creates the document from the project's template (`botsman config paths.requirements` says where).
2. Fill every section from the interview, in the person's vocabulary, following the hints in the template and the language rules in the config. Remove the hints you have filled. Keep it short: one or two pages for a feature set, three or four for a product.
3. **Out of scope is never empty.** If the person named nothing, propose what you would leave out and ask.
4. Show the document and wait for a yes. Their corrections go into the file, not into the chat.
5. `botsman intake` must report every section filled.

## 3. Settle or park the open points

For each open point: can the person answer it now? Then mark it `- [x]` with the answer. If it needs someone else and will hold work, it becomes a question once the epics exist ([/botsman ask](questions.md)); leave it open here and say so. An open point is not a reason to stop the intake.

## 4. Write the criteria

A criterion is one thing the finished product does, stated so that someone can check it. Tasks trace their acceptance criteria to these, and the coverage report shows which ones no task delivers.

1. Group them by scenario or capability: the group titles are usually the scenario names. Three to eight criteria in a group; split a group that grows past twelve.
2. Each criterion: one sentence, one behavior, observable from outside, no technology. "A customer can cancel an order until it ships", not "implement cancellation" and not "the API returns 409".
3. Include the unhappy paths the person described, and the constraints that can be checked (a limit, a deadline, a rule).
4. Show the list grouped, and wait for a yes.
5. Add them with the script, never by editing the file: `botsman criteria add "Group title" "First criterion" "Second criterion"`. It takes the next free IDs. `botsman criteria` lists the result.

Never renumber or reuse a criterion ID. A criterion that is dropped later stays out of the file; its number is not given to another.

## 5. Sketch the architecture

**A project with code.** Propose the list of modules from your map and, on a yes, write it to config `modules`. Write an overview only if the person wants one.

**A new project.** `botsman intake --scaffold --architecture` creates `overview.md` in the architecture folder.

1. Propose the shape in a few lines: what runs where, the stores, the outside services. Propose the modules: five to nine, each owning one thing.
2. For the stack, propose one option per choice with a reason, and ask which choices the person wants to make themselves. A choice they make now, or that is plainly settled by a constraint, goes in the overview as chosen. A choice that is still open, or that deserves an argument, becomes a decision ([/botsman decide](decide.md)): list it under "To decide".
3. Show the overview and the module list, wait for a yes, then write the overview and config `modules`.

Keep it a sketch. Anything detailed here will be wrong by the second epic; the decisions carry the detail.

## 6. Hand over

1. `botsman intake` and `botsman check`. Fix what they report.
2. Summarize in five lines: the problem, the scenarios, how many criteria in how many groups, what is open, what is to decide.
3. Suggest committing the new files, then `/botsman discover` to find the epics. Do not start it unasked.

## Coming back with new work

When the documents exist and the person brings a new stretch of work: interview only the new part, add its scenarios and scope to the requirements document (move what it replaces to Out of scope with a note), and add its criteria as new groups or to the groups they belong to. Then `/botsman discover` again for the epics the new groups need.

## Red flags

| Thought | What to do instead |
|---|---|
| "I can infer the requirements from the code" | The code says what exists, not what is wanted. Ask. |
| "They said 'a shop', I know what a shop needs" | Those are your requirements, not theirs. Propose them and let the person cut. |
| "I will write the epics while I am here" | No. The requirements are approved first; discover is its own step. |
| "Nobody knows, I will pick something reasonable" | It is an open point, with the name of who can answer. |
| "The criteria can be vague, the tasks will sharpen them" | A vague criterion cannot be traced or verified. Sharpen it now, with the person. |
