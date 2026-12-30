# One search provider, English only, eight vendored skills

> **Update 2026-12-30.** Four vendored skills have fork edits now, not two: `grill-me`,
> `grilling`, `improve-codebase-architecture` and `triage`. `grill-me`,
> `improve-codebase-architecture` and `triage` load a named skill by reading its `SKILL.md`.
> Pi has no Skill tool. `FORK_NOTICE.md` and `skills/matt-pocock/PROVENANCE.json` record each
> edit. The text below is kept as history.

The fork deleted nine of the ten search providers, the package `rpiv-i18n` with all translations,
and 18 of the 26 vendored skills.

## Reasons

- The owner uses one small model and wants a smaller repo.
- `web_search` stays. The model called it in 4 sessions, and each call failed only because no API
  key was set. One provider is enough. That provider is Tavily: it gives 1,000 free credits each
  month and needs no credit card.
- `web_fetch` uses plain HTTP, and optionally the GitHub interceptor. It does not use the Tavily
  extract endpoint, so a fetch uses no credits.
- The owner reads the English text. The translations added a package, locale files and a loader to
  each sibling that shows text.
- Each skill adds a name, and often a description, that a small model must read. The owner selected
  eight skills to keep: `codebase-design`, `diagnosing-bugs`, `domain-modeling`, `grill-me`,
  `grilling`, `improve-codebase-architecture`, `triage` and `writing-for-agents`.

## What stays, with the evidence

- `rpiv-ask-user-question`: 118 calls, and 116 of them got an answer.
- `rpiv-todo`: used in 26 of 261 sessions.

## Consequences

- `web_search` has no `provider` parameter, and `WEB_SEARCH_PROVIDER` has no effect. `/web-tools`
  asks only for the Tavily key. An old config that names a different provider still loads, and
  `web_search` uses Tavily.
- The language of the system and the command `/languages` have no effect on the text.
- Two vendored skills have fork edits now: `grilling` and `triage`. `triage` named a deleted skill.
- No skill in this repo writes specs or tickets. The format in `docs/agents/issue-tracker.md` stays.
- To get a deleted part back, use `git revert` or copy it from the Git history.
