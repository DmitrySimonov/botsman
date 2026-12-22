# /botsman sync

Bring tasks in line after the architecture docs changed outside `/botsman decide`.

This is not the Linear mirror. That is `botsman sync linear`: see [The Linear board](../../../../docs/delivery/README.md#the-linear-board) for when it runs and when a local run is allowed.

1. Find the last sync: the commit in `docs/delivery/sources/last-sync` (create it on the first run with the current `HEAD`).
2. `git diff <last-sync>..HEAD -- docs/architecture` (add the folder of the requirements documents, when they are in the repo). Group the changes by section.
3. For each change, find the tasks whose `refs` or `touches` point at that section or module. Show what each task needs: new or changed requirements, AC, links, or a new task.
4. On a yes, apply the changes, run `botsman check`, write the new commit to `last-sync`.
