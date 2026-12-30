# Changelog

All notable changes to `@hs1n/mono-loop` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **First release.** `/loop 5m <prompt>` sends the prompt now, then 5 minutes after each loop run settles. The interval units are `s`, `m` and `h`, from 60 s to 24 h. A word that looks like a time but is not an interval, such as `5min`, is an error.
- **Self-paced mode.** `/loop <prompt>` with no interval lets the model pick the next delay with the `loop_next` tool. The tool is active only while a self-paced loop runs. The delay is clamped to 60 s to 3600 s. `stop: true` ends the loop and shows the reason. From the third `noop: true` turn in a row, the delay is two times the request, up to 3600 s. A run with no call waits 1200 s, and the next prompt says so.
- **One turn at a time.** When the timer fires and the agent is idle with no pending messages, the loop sends the prompt with `pi.sendMessage({ customType: "mono-loop", … }, { triggerTurn: true })`. Otherwise it waits for the next settled run, or for the end of a compaction, and tries again every 5 s. At most one loop turn waits. A sent turn that no run starts within 120 s of idle counts as a failed run. The next timer starts at the settle of the loop's own run. Each turn has the header line `Loop turn 3 of at most 20. Started by /loop at 14:05.`
- **Limits.** The loop stops at 20 turns, 8 hours or $1 of session spend since `/loop`. It also stops after 2 failed loop runs in a row (aborted, or ended with an error). Set `maxTurns`, `maxDurationHours`, `maxCostUsd` and `maxFailures` in `~/.config/mono-loop/config.json`. A file that does not parse gives the defaults, with one warning. The spend is the `costSince` sum of `@hs1n/mono-sidecall`.
- **Pause, stop and status.** Esc on a loop run pauses the loop: `/loop resume` goes on, `/loop off` stops it. `session_shutdown` stops the loop, and nothing restores it. `/loop` shows the prompt, the mode, the turns, the next fire time, the spend and the limits. The status line shows `loop #3 · next 4m`. A second `/loop` asks to replace the loop; with no UI it refuses.
- **Compaction.** A loop run with a failed compaction counts as a failed run, unless a later compaction of the run succeeds. An aborted compaction does not count. The first run after a compaction that is not a loop turn gets one hidden message. It gives the loop prompt, the mode and the turn count. It says not to do the loop prompt in that run.
