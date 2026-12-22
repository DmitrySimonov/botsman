# Configuration

`.botsman/config.json`. A missing key means its default; `botsman config` prints the merged result. Lines starting with `//` are comments. Patterns are regular expressions without capturing groups. The full file with defaults is [`templates/config.json`](../templates/config.json).

| Key | Default | Meaning |
|---|---|---|
| `version` | `1` | The format of the project's files. A script that only knows an older format refuses to run and asks for `init --update`. |
| `project.name` | folder name | Shown at the start of each session |
| `paths.delivery` | `docs/delivery` | Epics, tasks, questions, templates |
| `paths.decisions` | `docs/decisions` | One subfolder per decision kind |
| `paths.architecture` | `docs/architecture` | The documents that task `refs` cite |
| `paths.criteria` | `docs/delivery/sources/criteria.tsv` | Optional list of requirement criteria (below) |
| `paths.requirements` | `docs/delivery/sources/requirements.md` | Optional. The requirements document `/botsman intake` writes |
| `git.base`, `git.remote`, `git.branch_prefix` | `main`, `origin`, `task/` | A branch `task/<ID>-…` claims the task |
| `ids.task` | `[A-Z]+-\d+` | The shape of a task ID |
| `ids.question_prefix` | `Q` | Questions are `Q-001` |
| `ids.decision_epic` | empty | The epic that holds decision and spike tasks, if you keep one. It needs no discussion. |
| `ids.backlog_epic` | empty | The epic that holds one-off tasks added with `botsman add`. It needs no discussion, and its tasks need no `refs`. |
| `decisions.kinds` | `{ "engineering": { "ids": ["ADR-\\d+"] } }` | Kinds of decisions: folder name → the ID patterns of that kind, and optionally `answered_by` for a kind the team does not decide itself |
| `decisions.new_prefix` | `ADR` | Prefix of a decision made during the work |
| `requirements.name` | `requirements` | What your requirements document is called in output (`PRD`, `spec`) |
| `requirements.criterion_id` | `\d+\.\d+` | The shape of a criterion ID |
| `requirements.traces` | `[]` | More trace forms your criteria may use, for example `spec §\d+` |
| `refs.file`, `refs.section_mark` | `\d\d`, `§` | The form of a task ref: `01 §4 Title` finds section 4 in the architecture file that starts with `01-` |
| `modules` | `[]` | Your module names. When set, `touches`, epic `modules` and decision `scope` must use them. |
| `scope.broad` | `[]` | Modules so wide that a decision scoped to them is only "also in scope", not a must |
| `vocab.kinds`, `vocab.areas`, `vocab.artifact_kinds`, `vocab.vague` | see the template | Task kinds, who can take a task, artifact kinds, words not allowed in criteria |
| `language.forbidden`, `language.preferred`, `language.title` | empty | Wording rules for copy, code and names. They go into every brief and review pack. |
| `gates.*` | all `true` | Turn a gate off |
| `plan_kinds` | `code, infra, test, ops` | Task kinds that need a plan |
| `breakdown.parallel` | `3` | Planner agents at once |
| `build.review_rounds`, `build.fix_attempts`, `build.min_reviews` | `3`, `2`, `2` | Limits of the build loop, and the review rounds a build needs |
| `build.mode` | `pod` | Who implements in `/botsman build`: `pod` (an implementer agent) or `inline` (the main session). Reviews are always fresh agents. |
| `verify.test_command`, `verify.timeout_s` | empty, `600` | How `evidence --run` runs one test file again, with `{file}`: `"npm test -- {file}"` |
| `github.issues`, `github.label`, `github.epic_prefix`, `github.state_prefix` | `false`, `botsman`, `epic:`, `state:` | The GitHub Issues mirror |
| `small.plan`, `small.min_reviews`, `small.max_ac` | `false`, `1`, `3` | The short lane for `size: small` tasks: whether they need a plan, their review rounds, and the most AC one may have |
| `claims.stale_days` | `7` | Days without a commit or pull request activity after which a claim is idle. `0` turns it off. |
| `models.*` | `inherit` | Model per role: orchestrator, planner, specialist, implementer, reviewer, second_reviewer, verifier; plus `fallback` and `effort` |
| `session_start.enabled`, `session_start.github` | `true`, `false` | The hook, and whether it reads pull requests |
| `standup.since` | `24h` | Default window |
| `linear.*` | off | Team key, repo URL, label, state names, GitHub login → Linear email |

A project with product decisions that only the product owner can make, numbered `P1`, `P2`:

```json
"decisions": {
  "kinds": {
    "product": { "ids": ["P\\d+"], "answered_by": "product owner" },
    "engineering": { "ids": ["ADR-\\d+"] }
  },
  "new_prefix": "ADR"
}
```

## The criteria file

Optional. When it exists, `check` validates criterion IDs in traces, and `generate` writes a coverage report: which criteria no task proves. Tab-separated, one criterion per line, `#` for comments:

```
# group	part	group title	id	text
1	A	Orders	1.1	A customer can place an order
1	A	Orders	1.2	A customer can cancel an order
```

An epic lists the groups it delivers in `criteria_groups`; a task lists its criteria in `criteria`.

## Models

Each role's model is a config key. `inherit` means the model of the session that starts the agent. The role files in `.claude/agents/` also say `model: inherit`; put a model name there to pin a role.

## The Linear mirror

Optional. `init --linear` adds `.github/workflows/linear-sync.yml`. Set `linear.team` in the config and the repository secret `LINEAR_API_KEY`. The sync runs one way, repository → Linear: epics become projects, tasks become issues, computed states pick the column. It only touches issues with its own label. Agents never run it.

## The GitHub Issues mirror

Optional. `init --github` adds `.github/workflows/github-sync.yml`; set `"github": { "issues": true }` in the config. It needs no secret: the workflow's own token is enough. One issue per task, an `epic:` label and a `state:` label, closed when the task is done or dropped. It runs one way, repository → issues, and only touches issues that carry its label and its marker. Agents never run it.
