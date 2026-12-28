# @hs1n/mono-autoname

An automatic session namer for [Pi Agent](https://github.com/badlogic/pi-mono). When an unnamed
session receives its first prompt, the extension makes one small side call to the session model
to set a short task title, so `/resume` shows a readable name instead of the raw first prompt.

## Install

This package is in [`hs1n/pi-monocoque`](https://github.com/hs1n/pi-monocoque), a 20-package
monorepo. Nothing is published to npm. Install the repo as a Pi source:

```sh
pi install git:github.com/hs1n/pi-monocoque
```

Restart Pi, or run `/reload` in a running session.

## Quick start

Start a new session and send your first prompt, for example
`幫我把 statusline 的 tools/err 重複顯示改簡單`. Within about a second `/name` and the `/resume`
list show a short title such as `statusline 精簡顯示`. A session that already has a name
(`pi --name`, `/name`, or an earlier auto-name) is left untouched.

## What you get

- **Readable `/resume` list**: unnamed sessions get a short task title instead of showing the
  first prompt, and the title follows the prompt's language.
- **First prompt only**: each unnamed session is tried at most once per run, so later prompts do
  not call the model again. A first prompt that says little (`繼續`, `look at this`) is named
  when its run ends, from the prompt and the start of the assistant's reply. A prompt that starts with `/` (a skill, a prompt template or a
  command) does not count: the session is named from the first prompt that says the task.
- **No blocking**: naming runs in the background; your prompt and the agent run start at once.
- **Fail-soft fallback**: with no session model, no model runtime, or an unusable reply, the
  title falls back to the trimmed first line of the prompt.
- **Never overwrites a name**: a name set by `pi --name`, `/name` or an earlier auto-name wins,
  including a manual rename while the side call is still in flight.
- **Usage counted in your session**: each title call records what it spent with `pi.appendUsage`
  (`kind: "autoname"`), so the footer cost and `/session` count it.

## Configuration

The config file is `~/.config/mono-autoname/config.json` (or
`$XDG_CONFIG_HOME/mono-autoname/config.json`). It is read fresh on each prompt.

| Setting | Effect | Default |
| --- | --- | --- |
| `enabled` | Whether an unnamed session is named automatically from its next prompt | `true` |

## Reference

- [Architecture](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-autoname/docs/architecture.md) —
  module map, naming lifecycle and fallback rules.

## Requirements

- Pi Agent `>=1.8.0`, for `setSessionName`/`getSessionName` and the model runtime facade used by
  the side call.

## License

MIT — see [LICENSE](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-autoname/LICENSE).
