---
name: commit
description: Create git commits from the current changes, grouped by purpose, with clear messages in the style of the repository. Use when the user asks to commit, says "commit this" or "commit my changes", or wants help with a commit message.
---

# Commit changes

If the user gave a message or a hint, use it. If not, write the message from the changes.

## 1. Look at the repository

Run these commands:

```sh
git status --short
git diff --stat HEAD
git log --pretty=%s -n 20
```

- If `git status` says that this is not a git repository, tell the user to run `git init`. Then stop.
- If the repository has no commit yet, `HEAD` does not exist. The second and third commands fail. Use `git diff --stat --cached` and `git diff --stat` instead, and continue.
- If there are no changes, tell the user. Then stop.

Run `git diff HEAD -- <path>` for each file whose change you do not already know. With no commit yet, use `git diff --cached -- <path>` and `git diff -- <path>`. Read an untracked file before you commit it, unless this session wrote it.

## 2. Plan the commits

- Include only the files that belong to this work. If this session did not change a file, leave it unstaged and name it in the plan. If this session changed no files, ask the user which files to include.
- Put one logical change in each commit. Do not mix a fix, a feature and a refactor.
- Match the subject style of the recent commits: prefix, length and upper or lower case. If there is no clear style, use a short sentence in the imperative mood, with no prefix.
- Say why the change was made, not only what changed.
- Look for sensitive data in the changes: API keys, tokens, passwords, `.env` files. If you find any, do not commit that file. Tell the user.

## 3. Ask for confirmation

Show the files and the full message of each commit. Then ask in plain text: "Create these commits?" Stop and wait for the answer. Do not stage or commit before the user says yes. If the user wants a change, change the plan and ask again.

## 4. Commit

For each commit in the plan:

1. Run `git diff --cached --name-only`. If it lists files that are not in this commit, tell the user and ask what to do.
2. Run `git add -- <path> <path>` with the exact paths that have unstaged or untracked changes. Skip a path that is already fully staged: `git add` fails on a staged deletion or on the old name of a staged rename. Never use `git add -A`, `git add .` or `git commit -a`.
3. Run `git commit` with the confirmed message.

If a hook fails, show the error. Do not use `--no-verify`.

At the end, run `git log --oneline -n <number of new commits>` and show the result.

## Attribution

Write each message as the user. Never add a co-author line, a "Generated with" line, or other credit to Claude or an AI tool.
