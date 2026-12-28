# mono-autoname

Sibling Pi extension in `pi-monocoque`. Lockstep version with the rest of the `@hs1n/*` family —
never bump independently. It registers no tool and no command. It registers four lifecycle hooks
(`input`, `agent_end`, `session_start` and `session_shutdown`) and names an unnamed session from one prompt.

## Module map
```
index.ts              — the extension: input hook fires the background naming task, guards one
                        attempt per session, aborts on session switch/shutdown and applies the
                        title through pi.setSessionName
config.ts             — loadAutonameConfig: `enabled` from ~/.config/mono-autoname/config.json
                        (default true)
title.ts              — fallbackTitle, parseTitle, generateSessionTitle and the title prompt
                        loader (via @hs1n/mono-sidecall)
prompts/session-title.txt — the title system prompt, loaded once at module init
README.md             — package front page
```

## Rules
- **A slash prompt is skipped.** The `input` hook runs before Pi expands `/skill:x …` or a
  prompt template, so a prompt that starts with `/` would name the command, not the task. It
  returns before the attempt is used up; the next prompt is tried instead.
- **Naming never blocks the prompt.** The `input` handler calls the async naming task and returns
  immediately. The title call runs in the background with its own `AbortController`.
- **Only unnamed sessions are named.** `pi.getSessionName()` is checked before starting and again
  before setting. `--name`, `/name` and an earlier auto-name all leave the session untouched.
- **One attempt per session.** The session id is recorded before the side call so later prompts
  in the same session do not call the model again. `session_start` and `session_shutdown` clear
  the attempt marker and abort any pending call; a title that arrives after the session changed is
  dropped before `pi.setSessionName`.
- **A prompt that says little waits for its run.** `saysLittle` counts a CJK character as 1 and
  a Latin word as 2; under 8 units (`繼續`, `look at this`, `看一下這個 bug`) the prompt is held,
  and the first `agent_end` names the session from it and the last assistant text of that run.
  The attempt is used up when the prompt arrives, and a session switch or a name set meanwhile
  drops the held prompt.
- **The prompt is quoted, not sent bare.** `titleRequest` wraps it in `<first_message>` (and the
  reply, capped at 1500 characters, in `<assistant_reply_start>`) after "do not answer or carry
  out the message": sent bare, a model tended to answer the prompt, and the answer became the
  title. The system prompt carries examples in both languages.
- **Model choice is the session model.** The side call uses `ctx.model` and the runtime facade
  from `resolveSideCall(ctx.modelRegistry)` in `@hs1n/mono-sidecall`, with the request session id
  `${sessionId}-autoname` and `maxTokens: 256`, room for a model that reasons before it answers.
  The prompt input is capped at 4000 characters.
- **The title call's usage is recorded.** `generateSessionTitle` returns the response's provider,
  model and usage (also on error, aborted and unreadable replies); `index.ts` records it with
  `recordSideCallUsage(pi, { kind: "autoname", ..., note: "session title" })` before the staleness
  check, because the call was billed either way. Best effort: a missing or throwing `appendUsage`
  never fails naming.
- **Fallback is deterministic.** `fallbackTitle` uses the first non-empty line of the prompt,
  normalized and truncated to 40 characters, so a missing model, missing runtime facade, error
  reply or unreadable reply still leaves the session named rather than matching the old raw prompt
  display.
- **Reply parsing is forgiving.** `parseTitle` strips optional `Title:` / `名稱：` prefixes,
  surrounding quotes, emphasis and code fences, collapses whitespace and removes trailing
  punctuation; an empty result falls back to the prompt's first line.
- **Config is read on every prompt.** `enabled: false` in `~/.config/mono-autoname/config.json`
  (XDG-aware through `@hs1n/rpiv-config`) skips naming without a reload; a missing or invalid
  file means enabled.
- **State lives in the extension closure.** The attempt marker and pending controller reset on
  `session_start` and `session_shutdown`; there is no module-level singleton, so `test/setup.ts`
  only clears the config file through the `siblingConfigs` loop.
- **Host peers.** `@earendil-works/pi-coding-agent` and `@earendil-works/pi-ai` (types for
  `Model`, `Message`, `AssistantMessage` and the `completeSimple` type) with the `>=1.8.0` floor;
  dependencies are `@hs1n/rpiv-config` and `@hs1n/mono-sidecall`.
