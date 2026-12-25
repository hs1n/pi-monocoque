# mono-timestamps

Sibling Pi extension in `pi-monocoque`. Lockstep version with the rest of the `@hs1n/*` family —
never bump independently. It registers no tool and no command. It adds one display-only Markdown
transformer.

## Module map

```
index.ts        — the extension: registerMarkdownTransformer for user and assistant text
time-format.ts  — formatClock: local HH:mm; prefixClock: safe [HH:mm] prefixing for inline
                  prose vs Markdown blocks
README.md       — package front page
```

## Rules

- **Transcript times come from persisted entries only.** The Markdown transformer receives
  `timestamp` only while rendering persisted session entries. Live messages and streaming updates
  get `undefined`. Return the Markdown unchanged in that case; do not guess a time.
- **Display-only.** The transformer adds `[HH:mm]` to the rendered Markdown. It never writes the
  timestamp into the session JSONL and never puts it in model context.
- **Safe prefixing.** Plain prose gets `[HH:mm] ` inline. When the message starts with whitespace
  or a Markdown block (fence, heading, blockquote, list, table, thematic break), put `[HH:mm]`
  on its own paragraph first so block parsing stays intact.
- **One label per message.** Pi calls a transformer once per text block, so an assistant
  message of text, tool call, text has two blocks. The transformer remembers each message's first
  block by `messageId` and its text (so a re-render on resize labels the same block) and labels
  only that one. It keeps at most 2,000 messages, dropping the oldest first.
- **Only user and assistant.** Register the transformer with
  `messageTypes: ["user", "assistant"]`, so thinking, tool output, custom messages and summaries
  keep their existing rendering.
- **No UI surface.** This package does not call `setStatus`, `setTitle`, `setWidget` or set a
  timer. Live last-message relative time belongs to `mono-desk`'s terminal title.
- **State lives in the closure.** There is no module-level singleton state, so `test/setup.ts`
  needs no reset for this package.
- **Only one host peer.** The package imports types from `@earendil-works/pi-coding-agent` only;
  keep its `peerDependencies` to that package with the `>=1.8.0` floor.
