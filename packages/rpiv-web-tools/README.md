# @hs1n/rpiv-web-tools

Let the model answer from the live web, not from its training data. `rpiv-web-tools` adds two
tools to [Pi Agent](https://github.com/badlogic/pi-mono). `web_search` sends a query to
[Tavily](https://tavily.com) and returns titled results with URLs and snippets. `web_fetch` reads an
http/https page as text.

## Install

This package is in [`hs1n/pi-monocoque`](https://github.com/hs1n/pi-monocoque), a 20-package
monorepo. Nothing is published to npm. Install the repo as a Pi source:

```sh
pi install git:github.com/hs1n/pi-monocoque
```

Restart Pi, or run `/reload` in a running session. The same install loads `mono-subagent`,
which supplies the `Agent` tool.

[INSTALL-FORK.md](https://github.com/hs1n/pi-monocoque/blob/main/INSTALL-FORK.md) gives the
live-checkout install (`pi install <path>`) and `scripts/fork-pi-install.sh` (one Pi entry per package).

## Quick start

`web_search` needs a Tavily API key. Tavily gives 1,000 free credits each month, and one search uses
1 credit. Get a key at [tavily.com](https://tavily.com), then run:

```
/web-tools
```

Type the key. You can also export it and not run the command:

```sh
export TAVILY_API_KEY=…
```

Then ask the model a question that needs current information. It calls `web_search`, and then
`web_fetch` on the useful URLs. `web_fetch` needs no API key and uses no Tavily credits.

## What you get

- **Answers from the live web**: each `web_search` call returns 1–10 titled results with URLs
  and snippets. The built-in guidance tells the model to add a `Sources:` section with
  markdown links.
- **A clear stop at the credit limit**: when your Tavily credits are used up, the error tells the
  model not to try again and to tell you.
- **Large pages do not fill the context**: `web_fetch` truncates long bodies. It writes the full
  text to a temp file that the model can read when it needs it.
- **The model cannot easily probe your internal network**: `web_fetch` refuses protocols other
  than http(s), and refuses a host that is, or resolves to, a private, loopback or metadata
  address. Every redirect hop is checked the same way. A DNS server that answers differently
  between the check and the connection (DNS rebinding) is not stopped; see `docs/tools.md`.
- **Bounded and marked as untrusted**: a body is read up to 5 MB within 30 s, and page text
  and the page title reach the model inside `<fetched_content>` tags with a note not to follow
  instructions in them.
- **GitHub links give repository content**: this is optional. When it is on, a github.com URL
  returns a file tree, a directory listing or the text of a file. The content comes from a
  cached shallow clone, not from the rendered HTML page.

## Configuration

`/web-tools` writes `~/.config/mono-web-tools/config.json` with mode `0600`. When
`XDG_CONFIG_HOME` is set, the directory root follows it. Run `/web-tools --show` to show the
resolved config, with the keys masked. `/web-tools` needs an interactive session.

| Key | What it does | Default |
| --- | --- | --- |
| `apiKeys.tavily` | The Tavily API key | none |
| `interceptors.github` | Turns on the GitHub URL interceptor | off |
| `guidance.<tool>` | Replaces the built-in tool guidance that the model sees | built-in text |

`TAVILY_API_KEY` has priority over the file. A key change applies on the next tool call. Guidance
changes apply on the next session start. A config file that names a different search provider still
loads, and `web_search` uses Tavily.

## Reference

- [Tool reference](https://github.com/hs1n/pi-monocoque/blob/main/packages/rpiv-web-tools/docs/tools.md):
  the `web_search` / `web_fetch` schemas, result envelopes, errors, dispatch order, truncation and the host guard.
- [Configuration](https://github.com/hs1n/pi-monocoque/blob/main/packages/rpiv-web-tools/docs/configuration.md):
  each config key, failure behavior, guidance overrides and the `/web-tools --show` output.
- [GitHub URL interceptor](https://github.com/hs1n/pi-monocoque/blob/main/packages/rpiv-web-tools/docs/github-interceptor.md):
  how to turn it on, its options, the URLs that it handles and how it gets content.

## Requirements

- **Node.js 22 or newer** and a running Pi Agent host.
- **A Tavily API key** before `web_search` works.
- **`gh` or `git`**, only for the GitHub URL interceptor. No other part of the package runs a
  shell command.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `TAVILY_API_KEY is not set` on each search | No Tavily key | Run `/web-tools`, or export the variable |
| `Tavily Search API error (401)` | The key is wrong | Run `/web-tools --show` to see which key is in use, then set the correct key |
| `Tavily usage limit reached (432)` or `(433)` | Your credits or your plan limit are used up | Wait for the next month, or change the limit on the Tavily dashboard |

## License

MIT. See [LICENSE](https://github.com/hs1n/pi-monocoque/blob/main/packages/rpiv-web-tools/LICENSE).
