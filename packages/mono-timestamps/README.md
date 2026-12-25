# @hs1n/mono-timestamps

Shows when each message was sent in [Pi Agent](https://github.com/badlogic/pi-mono). Persisted user
and assistant text messages get a compact `[HH:mm]` prefix in the transcript.

## Install

This package is in [`hs1n/pi-monocoque`](https://github.com/hs1n/pi-monocoque), a 20-package
monorepo. Nothing is published to npm. Install the repo as a Pi source:

```sh
pi install git:github.com/hs1n/pi-monocoque
```

Restart Pi, or run `/reload` in a running session.

## Quick start

Reload Pi and open a saved or resumed session. Each user and assistant text message starts with
its local time, for example `[14:33] 幫我檢查這個 bug`. Live messages during the current session
do not show an inline timestamp until the session is reloaded or resumed.

## What you get

- **Transcript timestamps**: persisted user and assistant text messages show `[HH:mm]` in local
  time. The timestamp is display-only and never enters the session file or model context.
- **Safe Markdown**: the prefix stays inline for plain prose and moves above the content when the
  message starts with a Markdown block such as a code fence, heading or list.
- **User and assistant only**: thinking blocks, tool output, custom messages and summaries keep
  their existing rendering.
- **No config**: the extension needs no settings and has no commands.
- **No UI side effects**: it registers no timer, status line or terminal title.

Live last-message relative time is handled separately by
[mono-desk](https://github.com/hs1n/pi-monocoque/tree/main/packages/mono-desk), whose terminal
title includes `last · 2m ago` when a session has messages.

## Reference

- [Architecture](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-timestamps/docs/architecture.md) —
  module map, rendering rules and the live-message limitation.

## Requirements

- Pi Agent `>=1.8.0`.

## License

MIT — see [LICENSE](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-timestamps/LICENSE).
