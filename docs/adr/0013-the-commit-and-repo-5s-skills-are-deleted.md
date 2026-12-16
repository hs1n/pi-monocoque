# The `commit` and `repo-5s` skills are deleted

The fork deleted two of its own skill sources: `skills/commit/` and `skills/repo-5s/`.

## Reasons

- Each skill adds a name and a description that a small model must read.
- The owner does not use them. Git commits come from plain Git commands.

## What stays, with the evidence

- `skills/matt-pocock/`: the eight vendored skills.
- `skills/skill-master/`: the Pi-native fork of Anthropic's `skill-creator`.

## Consequences

- The root `pi` manifest lists two skill paths: `./skills/matt-pocock` and
  `./skills/skill-master`. The repo ships 9 skills in total.
- 6 of the 9 skills are model-invocable. The other 3 stay behind `/skill:<name>`.
- To get a skill back, use `git revert` on its deletion.
