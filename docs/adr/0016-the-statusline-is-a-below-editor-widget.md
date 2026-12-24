# The statusline is a below-editor widget

## The context

`mono-statusline` wrote one string to the footer with `ctx.ui.setStatus("statusline", label)`.
Pi's built-in footer joins every extension status on one shared line and collapses
`\r`, `\n` and `\t` to spaces (`footer.js` `sanitizeStatusText`), so the statusline could never
be more than one line. `mono-desk` also writes a footer status (`desk`), and the two share that
line: a busy desk truncates the statusline and a long statusline truncates the desk.

Pi offers two multi-line surfaces for an extension: `ctx.ui.setWidget(key, content, { placement })`
rendered in the dock, and a full custom footer via `ctx.ui.setFooter`. A throwaway widget
prototype confirmed the widget path: a widget below the editor renders next to the built-in
footer.

The goal became a full plan for the editor-adjacent UI: decide which surface owns which
information, and fit the session totals into the statusline.

## The decision

Move the statusline entirely from `setStatus` to a factory-form widget with
`placement: "belowEditor"`. Do not keep a footer status entry for it. Render a single fixed line:
the present state (marker, Git status, live phase), then the last turn summary and the session
totals. A two-line draft was trimmed to one line after the five lines below the editor (two widget
lines plus three footer lines) proved too tall.

The allocation for the whole dock is:

- **belowEditor widget**: `mono-statusline` (1 line, always on). It is about the current
  session and stays visible while the turn runs.
- **aboveEditor widgets**: `rpiv-todos` and `mono-subagent-overview` (transient, auto-hide). They
  appear while work exists and clear afterwards.
- **footer line 1–2**: Pi's built-in cwd, model, token, cost and context usage. Not duplicated.
  _(Amended: the statusline now repeats the session-cumulative token and cost total, summed from
  the same session entries as the footer. That is the only way the total shows the usage entries of
  `mono-subagent`, `rpiv-advisor` and `mono-goal` in the always-visible line. cwd, model and
  context usage stay footer-only.)_
- **footer line 3**: `mono-desk` alone, the cross-session waiting signal.

## Why

- **The statusline is always on and updates per event.** It belongs in the dock, in the space
  right above the footer, not in a footer line that is shared and collapsed to one row.
- **`desk` benefits from the move.** With the statusline out of the footer, the desk message no
  longer competes for the same truncated line.
- **Factory form truncates.** Array-form widget lines are wrapped by `Text`, not truncated, so a
  long branch name would wrap to a third row. A factory component receives `render(width)` and uses
  `truncateToWidth`, matching `rpiv-todo`.
- **One line keeps the dock short and stable.** In fullscreen mode the dock shrinks to fit the
  terminal; a constant height avoids the transcript jumping when a status changes, and the
  session totals still fit on the line.
- **No custom footer.** `setFooter` replaces Pi's footer and would mean reimplementing cwd, model,
  tokens, context and session name. The widget leaves the built-in footer untouched.

## Considered Options

- **Keep `setStatus`, stay single line** — rejected: the footer collapses newlines and shares the
  line with `desk`.
- **Array-form widget** — rejected: word-wrap instead of truncation, 10-entry cap, and every update
  rebuilds the component.
- **Custom footer via `setFooter`** — rejected: replaces the built-in footer and duplicates its
  data.
- **Keep both status and widget** — rejected: the same state would render twice.
- **Below-editor widget** — chosen.

## Consequences

- The packaged README, `docs/architecture.md` and tests describe a single-line widget.
  `mono-statusline` now declares `@earendil-works/pi-tui` as a second host peer for
  `truncateToWidth`.
- RPC mode ignores factory widgets, so the statusline is TUI-only. This is recorded in the
  package guidance.
- Session totals live in the extension closure and start from zero on `/reload` and `resume`.
  Carrying them over needs session replay; not done here.
- The root `docs/architecture.md` widget-pattern note names the `belowEditor` variant and links
  here.
- Revisit if Pi adds a line-based footer status API or lets widgets share the footer row without
  replacing it.
