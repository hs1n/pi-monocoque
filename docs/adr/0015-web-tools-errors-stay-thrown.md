# The web tools keep throwing their errors

## The context

`rpiv-web-tools` (`packages/rpiv-web-tools/web-tools.ts`) implements `web_search` and `web_fetch`.
A failed provider call, an invalid URL or a refused private host throws an `Error` from `execute`.
Pi's host turns a thrown `execute` error into a tool result with `isError: true`, the error
message as the text content, and an empty `details` object.

The other tool packages (`rpiv-advisor`, `rpiv-todo`, `rpiv-ask-user-question`, `mono-subagent`)
return errors in-band: an `AgentToolResult` with `isError: true`, a typed `details.error` string
and `Error: `-prefixed content. A tool-integration audit flagged the split as an inconsistency.
The audit also offered two ways to fix it: catch provider errors inside `execute` and return a
structured error result, or keep the throw and document it as a deliberate choice. The audit did
not decide between them.

## The decision

Keep `web_search` and `web_fetch` throwing. Do not wrap their failures in a catch-and-return
error envelope. The provider clients keep throwing `Error`, the tools let it escape to the host,
and the renderers read the error state from `context.isError` / `result.isError` and show
`✗ <message>` from the content text.

The in-band error contract stays for the tools that own structured failure details. The root
guidance documents both shapes and names this ADR as the reason for the `web-tools` exception.

## Why

- **The host already treats a throw as an error result.** Throwing is the host's documented error
  path (`extensions.md` § tool results) and sets `isError: true`; it is not a success envelope.
- **There are no error details worth preserving.** A failed search or fetch has no replayable
  snapshot. The useful information is the error message, which the host keeps as content; the
  renderer shows it. Adding an error field to the `details` interface would add a consumed shape
  for a transient message that `details` never carries on success.
- **The package's boundary is already "hard failures throw".** `rpiv-web-tools/docs/architecture.md`
  states that boundary and the provider clients throw on missing keys, non-2xx responses and
  validation failure. Catching at the tool boundary would mean two places own failure wording or a
  larger refactor of the provider clients for no consumer benefit.
- **Both contracts stay testable.** Provider tests assert throws; renderer tests assert the error
  line from the error result the host builds. No tool signature changes.

## Considered Options

- **Catch in `execute` and return `{ isError: true, details: { ..., error } }`** — rejected: it
  changes the package's documented hard-failure boundary for detail that has no replay or UI
  value, and no consumer reads `details` on a failed web call.
- **Keep throwing and leave the inconsistency undocumented** — rejected: the next audit would
  re-litigate the same question.
- **Keep throwing and record it as an ADR with a root convention** — chosen.

## Consequences

- `web_search` and `web_fetch` failures arrive as `isError: true` tool results with empty
  `details`; `content` carries the error message, and the tool renderer draws `✗ <message>`.
- The in-band tools keep `details.error` and the `Error: ` content prefix. The root convention in
  `docs/architecture.md` names both shapes and links here.
- If a future consumer needs structured error fields from a web call (for example a retry UI that
  reads the HTTP status), revisit this ADR rather than adding `details.error` silently.
- Revisit if the provider clients stop throwing or if the host changes how thrown tool errors
  populate results.
