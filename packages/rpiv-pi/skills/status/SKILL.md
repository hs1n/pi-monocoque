---
name: status
description: Show where the pipeline work stands and which skill to run next, from the Markdown artifacts already in .mono/artifacts/. Lists the newest artifacts per topic with stage, date, and path, then names the likely next /skill:<name> and the reason. Read-only — never writes or edits a file. Use when the user asks "where am I", "what is the next step", "what stage is this feature at", or wants a summary of the pipeline artifacts. Not for git status.
argument-hint: "[topic]"
allowed-tools: Read, Glob, Grep, Bash(node *_helpers/artifact-index.mjs*)
shell-timeout: 10
---

# Pipeline Status

You tell the user where their work stands and which skill to run next. Your only source is the Markdown artifacts in `.mono/artifacts/`. There is no run state and no resume point, so the artifacts on disk are the full record.

This skill is read-only. Do not write, edit, move, or delete a file. Do not start the next skill. Only name it.

## Input

`$ARGUMENTS` — an optional topic filter, for example `export-json`. Empty → show all topics.

## Metadata

```!
node "${SKILL_DIR}/_helpers/artifact-index.mjs"
```

The Metadata block shows the index without the filter, because `$ARGUMENTS` does not reach the render step. **If `$ARGUMENTS` is not empty**, run the helper again with the topic. Use its output for the rest of this skill:

```
node "${SKILL_DIR}/_helpers/artifact-index.mjs" '<topic>'
```

Obey these rules for this command:

1. Put the topic in single quotes, as shown.
2. Remove each single quote (`'`) from the topic before you put it in the command.
3. Do not add other text, flags, or commands to this line.
4. Do not run a different command. This is the only command that this skill runs.

The helper output has this shape:

- Line 1 is `root: <path>`.
- `missing` — the `.mono/artifacts/` directory does not exist, or it is not a directory.
- `empty` — no Markdown artifact matches.
- `error: <text>` — the helper got a bad flag value. Tell the user the text. Stop.
- Else a header line and one tab-separated row per artifact: `date`, `bucket`, `stage`, `status`, `path`. The newest row is first. Each bucket shows its 3 newest artifacts. `status` is the frontmatter `status:` value, or `-`. `unreadable` means that the helper cannot read the file.
- A last line `skipped symlinks: <n>` can follow `empty` or the rows. The helper does not follow symlinks. Tell the user the count.

## Steps

### Step 1: Handle a missing or empty index

- If the output says `missing`, tell the user that `.mono/artifacts/` does not exist. Suggest `/skill:discover "<feature description>"` to start. Stop.
- If the output says `empty` and a topic was given, tell the user that no artifact matches the topic. Suggest a run without a topic. Stop.
- If the output says `empty` and no topic was given, suggest `/skill:discover`. Stop.

### Step 2: Group the rows by topic

1. Each stage names its own topic, so the filenames of one feature can differ. Put rows in one group when the filenames share a clear topic word.
2. If the grouping is not clear, read the frontmatter `topic:` of each newest artifact. Read only the frontmatter block, not the full file.
3. If two rows still do not clearly match, put them in different groups. Do not guess a link.

### Step 3: Find the next skill for each group

Use the stage of the newest artifact in the group. Use this table:

| Newest stage | Next skill | Reason |
| --- | --- | --- |
| `discover` | `/skill:research "<topic or path>"` | The requirements exist. The codebase facts do not. |
| `research` | `/skill:blueprint <path>`, or `/skill:quick-plan <path>` for small work | The facts exist. The plan does not. Use `/skill:explore` first if several approaches are valid. |
| `explore` | `/skill:blueprint <path>`, or `/skill:quick-plan <path>` for small work | The approach is chosen. The plan does not exist. |
| `acceptance` | `/skill:quick-plan --research <research path> --goal <goal path> --acceptance <path>` | The acceptance inventory exists. The plan does not. Only `quick-plan` reads the inventory. |
| `blueprint/quick-plan` or `elaborate` | `/skill:implement <plan path>`, then `/skill:validate <plan path>` | The plan exists. See the note below. |
| `validate` | `/skill:code-review <fixed point>` | The plan is validated. If the validation reports failures, fix them first with `/skill:implement` or `/skill:revise`. |
| `code-review` | `/skill:commit` | Reviews written before the vendored set replaced the in-package body: the review is an artifact. The current `/skill:code-review` reports in the conversation and writes none. |
| `architecture-review` | `/skill:blueprint <path>` | The polish plan exists. Blueprint takes it one phase at a time. |
| `pr-triage` | the disposition's next step in the triage document | Triage ends with a plain action, not a skill. |
| `create-handoff` | `/skill:resume-handoff <path>` | A handoff exists. Resume from it. Do not read its content again here. |
| `unknown` | none | Tell the user which bucket you do not know. |

Notes:

- `implement`, `code-review` and `commit` write no artifact. The artifacts cannot show if the code is
  already written or reviewed. If the user says the plan is implemented, name
  `/skill:validate <plan path>` instead.
- `implement` takes the plan as the description of the work. It does not walk the phases one by one,
  and it does not tick boxes in the plan. `validate` checks the plan against the tree.
- A plan with `status: in-progress` or `status: in-review` is not finished. Tell the user to finish the plan first.

### Step 4: Report

Present one block per group, the newest group first:

```
## {topic}

| Date | Stage | Status | Path |
| --- | --- | --- | --- |
| {date} | {stage} | {status} | `{path}` |

Next: `/skill:{name} {path}` — {reason}
```

- Use the paths from the helper output. Do not change them.
- Keep the report short. Do not summarize the content of an artifact.
- If there are more than 5 groups, show the 5 newest. Tell the user to run `/skill:status <topic>` for the others.

## Guidelines

- Read-only. Never write, edit, or delete a file.
- Never start the next skill. Name it, and let the user run it.
- Use only the helper output and frontmatter. Do not read source code. Do not run git.
- Say "not found" when the artifacts do not show a fact. Do not guess.
