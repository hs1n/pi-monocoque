# @hs1n/mono-loop

A repeat command for [Pi Agent](https://github.com/badlogic/pi-mono). You give `/loop` one
prompt and an interval. The extension then sends that prompt as a new turn again and again. It
stops at its turn, time, failure and spend limits.

## Install

This package is in [`hs1n/pi-monocoque`](https://github.com/hs1n/pi-monocoque). Nothing is
published to npm. Install the repo as a Pi source:

```sh
pi install git:github.com/hs1n/pi-monocoque
```

Restart Pi, or run `/reload` in a running session.

## Quick start

Type `/loop 5m check CI on main`. The prompt goes now, with the header line
`Loop turn 1 of at most 20. Started by /loop at 14:05.`. Five minutes after that run settles,
the next turn goes. The status line shows `loop #1 · next 5m`. Type `/loop off` to stop.

## What you get

| Input | Effect |
| --- | --- |
| `/loop 5m <prompt>` | Fixed interval. Sends the prompt now, then 5 minutes after each loop run settles. |
| `/loop <prompt>` | Self-paced. Sends the prompt now. The model picks the next delay with `loop_next`. |
| `/loop` | Shows the prompt, the mode, the turns, the next fire time, the spend and the limits. |
| `/loop off` | Stops the loop. The current run continues. |
| `/loop resume` | Goes on after a pause. |

- **No overlap**: the next timer starts when the loop's own run settles. A busy agent makes the
  loop wait for the next settled run, and at most one loop turn waits. The loop turn goes through
  the shared turn scheduler (`@hs1n/mono-turn-kit`). Other automatic turns, such as a desk answer
  or a goal continuation, go first.
- **Strict limits**: the loop stops at 20 turns, 8 hours or $1 of session spend since `/loop`.
  It also stops after 2 failed loop runs in a row. Each stop notice names the limit.
- **Esc pauses**: when you press Esc on a loop run, the loop pauses until `/loop resume`.
- **Self-paced mode**: the `loop_next` tool is active only during a self-paced loop. The delay is
  60 s to 3600 s, and `stop: true` ends the loop with a reason for you.
- **One loop per session**: a second `/loop` asks to replace the first. With no UI, it refuses.
- **Same guards**: each loop turn goes through the same guards as a typed prompt. The loop
  adds no tool rights.
- **Session only**: `/reload`, `/new`, `/resume` and quit stop the loop. Nothing restores it.

## Configuration

The config file is `~/.config/mono-loop/config.json` (or
`$XDG_CONFIG_HOME/mono-loop/config.json`). It is read at each `/loop` start. A loop keeps the
limits of its start. A file that does not parse gives the defaults, with one warning.

| Setting | Effect | Default |
| --- | --- | --- |
| `maxTurns` | The most loop turns of one loop | `20` |
| `maxDurationHours` | The most wall time of one loop, in hours | `8` |
| `maxCostUsd` | The most session spend since `/loop`, in US dollars | `1` |
| `maxFailures` | The most failed loop runs in a row (aborted, an error result, or a failed compaction) | `2` |

## Reference

- [Architecture](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-loop/docs/architecture.md) —
  module map, the send rule, the limits and the self-paced delay.

## Related

- [`mono-goal`](https://github.com/hs1n/pi-monocoque/tree/main/packages/mono-goal) — when a
  `/goal` is active, it checks each settled run, loop runs included. The two do not import each
  other.

## License

MIT — see [LICENSE](https://github.com/hs1n/pi-monocoque/blob/main/LICENSE).
