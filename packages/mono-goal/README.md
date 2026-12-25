# @hs1n/mono-goal

A goal checker for [Pi Agent](https://github.com/badlogic/pi-mono). Set a goal with `/goal`, and
after each settled run a model call checks whether the final assistant output achieves it. When it
does not, the extension sends a follow-up so the agent keeps working, up to 3 continuations by
default.

## Install

This package is in [`hs1n/pi-monocoque`](https://github.com/hs1n/pi-monocoque), a monorepo of Pi
extensions. Nothing is published to npm. Install the repo as a Pi source:

```sh
pi install git:github.com/hs1n/pi-monocoque
```

Restart Pi, or run `/reload` in a running session.

## Quick start

Run `/goal finish the migration and make the tests pass`. Work as usual. When the agent's run
settles, the extension asks the session model whether the final output meets the goal. If not, it
shows `Goal not met (1/3): …` and sends the agent back to work. When the goal is met it shows
`Goal achieved: …`. `/goal off` clears the goal (`clear` and `none` are accepted too), and `/goal`
alone shows its status.

## What you get

- **Goal-aware completion**: the check runs after the whole agent run settles, on the final
  assistant output, not on intermediate tool calls.
- **Automatic continuation**: an unmet goal sends a follow-up that names the missing item and
  starts the next turn, up to the continuation limit.
- **Bounded loop**: the default limit is 3 continuations (`/goal --max N <text>` overrides it for
  one goal). After that the goal is marked exhausted and the loop stops.
- **Fail-soft check**: a missing model, an aborted judge call, an unreadable reply or a thrown
  error shows a notice and stops that check; it never loops on a broken judge.
- **No extra UI**: it only uses notices and `/goal`; there is no widget, footer entry or tool.
- **Judge usage counted in your session**: each judge call records what it spent with `pi.appendUsage` (`kind: "goal"`), so the footer cost, the session totals and `/session` count it.

## Configuration

The config file is `~/.config/mono-goal/config.json` (or `$XDG_CONFIG_HOME/mono-goal/config.json`).
It is read fresh on each `/goal <text>`.

| Setting | Effect | Default |
| --- | --- | --- |
| `maxTurns` | Maximum automatic continuations for an unmet goal, a positive integer | `3` |

## Reference

- [Architecture](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-goal/docs/architecture.md) —
  module map, judge contract and lifecycle.

## Requirements

- Pi Agent `>=1.8.0`, for the host model runtime facade used by the side call.

## License

MIT — see [LICENSE](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-goal/LICENSE).
