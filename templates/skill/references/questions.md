# /botsman ask · /botsman answer <Q>

A question is a missing **fact**: what a provider returns, what a requirement sentence means, what a law requires. A **choice** between options is a decision (`/botsman decide`), not a question.

## ask

1. Write `docs/delivery/questions/Q-nnn-<slug>.md` from `docs/delivery/_templates/question.md`. Next free number, never reused.
2. `ask`: who can answer (for example `client`, `provider`, `counsel`, `team`). `blocks`: the tasks that cannot be finished without the answer.
3. Write the question so it can be sent as is: one question, the context in two sentences, what changes depending on the answer.
4. Run `botsman check`.

## answer

1. Record the answer and its source (message, call, doc, trial result) in **Answer**. Set `status: answered`.
2. Put the fact where it belongs: the architecture doc that owns the topic, with the question id in the change.
3. If the answer turns into a choice, set `status: promoted`, write the decision with `/botsman decide`, and point `answer_ref` at it.
4. Update the tasks in `blocks`: requirements and AC now reflect the fact. Run `botsman check`.
