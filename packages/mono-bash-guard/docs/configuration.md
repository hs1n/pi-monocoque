# Configuration

The guard reads `~/.config/mono-bash-guard/config.json` on each call. If you set
`$XDG_CONFIG_HOME`, use `$XDG_CONFIG_HOME/mono-bash-guard/config.json`.

```json
{
  "enabled": true
}
```

| Setting | What it does | Default |
| --- | --- | --- |
| `enabled` | `false` turns the guard off: no `bash`, `edit` or `write` call is blocked, and the system prompt gets no guideline. | `true` |

`enabled` must be a JSON boolean. A missing file, a malformed file, or any other value falls back
to `true`.

A change applies to the next tool call without `/reload`. The guideline in the system prompt is
read at the start of each run, so turn the guard off before you start a run that needs a blocked
command.
