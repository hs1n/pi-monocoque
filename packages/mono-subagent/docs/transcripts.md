# Transcripts

When `subagentTranscripts` is `true` (the default) and the parent session has a session file, each
child writes a normal Pi session file (JSONL):

```
<agentDir>/subagents/<parent-session-id>/<timestamp>_<child-session-id>.jsonl
```

`<agentDir>` is the Pi agent directory (`~/.pi/agent` by default). The file header names the parent
session file in `parentSession`.

## During and after the run

- The running updates carry `details.transcriptPath` as soon as the child session exists, and the
  running row shows the path so you can `tail -f` it.
- Pi writes the file after the first message. A call that stops before its prompt has no file, and
  a final `transcriptPath` is present only when the file exists.
- The expanded result row shows the path.
- `/subagents` shows the tail of the selected child's transcript (the last readable lines from the
  end of the file) and refreshes it once a second while the overlay is open. It parses Pi's session
  JSONL format directly (`entry.type === "message"`, `message.role`, `message.content`) — that is a
  host-file coupling, not a public read API; update the parser if Pi changes the format.
- A parent session without a session file keeps no child transcript; transcript writing is best
  effort and never fails a dispatch.

## Retention

At each session start, files older than 14 days under `<agentDir>/subagents/` are deleted, then
empty folders are removed. Symlinks are skipped. Turn transcripts off with
`"subagentTranscripts": false` in `models.json`.
