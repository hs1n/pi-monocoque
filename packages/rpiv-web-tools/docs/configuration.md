# Configuration reference

Where the config file lives, every key it accepts, how malformed values are
handled, and the full `/web-tools` command surface.

## File location

```
~/.config/mono-web-tools/config.json
```

The directory root is XDG-aware: when `XDG_CONFIG_HOME` is set to an absolute
path (or a `~`-prefixed one), the file is
`$XDG_CONFIG_HOME/mono-web-tools/config.json` instead. An unset, empty,
whitespace-only, or relative `XDG_CONFIG_HOME` is ignored and `~/.config` is
used.

**Legacy fallback is read-only and one-way.** If no file exists at the
XDG-resolved path, the always-`~/.config` location is read instead, so a config
written before you set `XDG_CONFIG_HOME` is still found. Writes always go to the
XDG-resolved path — nothing is copied back. A *malformed* file at the XDG path
does not fall back; it warns and yields an empty config.

The file is written with mode `0o600` (user read/write only). The chmod is
best-effort: some filesystems ignore it, and it never gates whether the save
succeeded. When the write itself fails, `/web-tools` says so explicitly rather
than claiming a save:

```
Failed to save Tavily API key to ~/.config/mono-web-tools/config.json — disk write failed
```

## Keys

| Key | Type | Default | What it does |
| --- | --- | --- | --- |
| `apiKeys.tavily` | string | unset | The Tavily API key |
| `provider` | string | unset | Not read. `/web-tools` writes `"tavily"`. Any other value is accepted, and `web_search` uses Tavily |
| `apiKey` | string | unset | Not read: it is an old Brave key. The next `/web-tools` save deletes it |
| `guidance.web_search.description` | string | built-in description | Tool description the model sees for `web_search` |
| `guidance.web_search.promptSnippet` | string | `"Search the web for up-to-date information"` | One-line description the model sees for `web_search` |
| `guidance.web_search.promptGuidelines` | string[] | 4 built-in lines | Usage rules the model sees for `web_search` |
| `guidance.web_fetch.description` | string | built-in description | Tool description the model sees for `web_fetch` |
| `guidance.web_fetch.promptSnippet` | string | `"Fetch and read content from a specific URL"` | One-line description the model sees for `web_fetch` |
| `guidance.web_fetch.promptGuidelines` | string[] | 4 built-in lines | Usage rules the model sees for `web_fetch` |
| `interceptors.github` | `boolean \| object` | absent → disabled | GitHub URL interceptor opt-in — see [github-interceptor.md](github-interceptor.md) |

Every key is optional, and unknown keys round-trip untouched — the file is never
rewritten to drop fields it does not recognise.

## Failure behaviour

The whole file degrades to an empty config rather than crashing the session when
it is missing, is not valid JSON, or is a directory. A schema violation degrades
per field: only the offending paths are dropped for the session (an empty config
remains the floor when nothing salvageable is left).

Guidance validation is independently fail-soft: an empty string, a wrong type,
or an empty array in any `promptSnippet` / `promptGuidelines` / `description`
field silently falls back to the built-in default for that field alone. The
other fields are unaffected.

## Executor guidance overrides

`description`, `promptSnippet` and `promptGuidelines` control what the model is told about each
tool. Note the per-tool nesting under `guidance.web_search` and
`guidance.web_fetch` — this differs from the flat `guidance` shape used by
single-tool siblings such as `rpiv-ask-user-question` and `rpiv-todo`.

```json
{
  "apiKeys": {
    "tavily": "tvly-..."
  },
  "interceptors": {
    "github": true
  },
  "guidance": {
    "web_search": {
      "promptSnippet": "Search the web for current docs and library versions",
      "promptGuidelines": [
        "Only call web_search when training-data answers may be stale.",
        "Always include a Sources: section with markdown hyperlinks."
      ]
    },
    "web_fetch": {
      "promptSnippet": "Fetch a specific URL and read its content"
    }
  }
}
```

Each field is independent: omit one and its built-in default is kept.

**Guidance is read once, at registration time**, so guidance edits take effect
on the next Pi session start. The key, by contrast, is re-read on every tool
call — a new key needs no restart.

## `/web-tools`

Description: *Configure the Tavily API key used by `web_search`*.

Running it with no arguments prompts for the Tavily API key. Pressing Enter on an empty input keeps
the key that the file has. A save keeps all other fields in the file.

The command requires an interactive session; without one it reports
`/web-tools requires interactive mode` and does nothing.

### `--show`

The only flag. It prints the resolved configuration without changing anything:

- the config file path in use
- the Tavily key in use, masked as first four characters, `...`, last four characters — with the
  env-var and config-file values shown separately so you can see which one won. Unset values
  render `(not set)`
- a `URL interceptors:` block reporting the GitHub interceptor's state

Any other argument is ignored and falls through to the key prompt.

## Environment variables

| Variable | Effect |
| --- | --- |
| `XDG_CONFIG_HOME` | Config directory root; must be absolute or `~`-prefixed, else ignored |
| `TAVILY_API_KEY` | The Tavily API key; wins over `apiKeys.tavily` |
| `GITHUB_TOKEN` | Read only to display it masked in `/web-tools --show`; GitHub auth itself flows through `gh` |

All values are trimmed, so an empty or whitespace-only variable counts as unset.
