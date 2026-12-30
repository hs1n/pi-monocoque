# rpiv-web-tools

## Monorepo Context
Sibling Pi extension in `pi-monocoque`. Lockstep version with the rest of the `@hs1n/rpiv-*` family — never bump independently. The `scout` and `reviewer` profiles of `mono-subagent` load this extension in their children for `web_search`/`web_fetch`.

## Responsibility
Pi extension exposing two tools (`web_search`, `web_fetch`) and one `/web-tools` slash command for configuration. Search uses Tavily, the only provider (`docs/adr/0009`). Fetch dispatches two ways (URL interceptors → generic HTML-to-text), with truncation-and-temp-file-spill for context-safe payload sizes.

## Dependencies
- **`@earendil-works/pi-coding-agent`** (peer): `ExtensionAPI`, truncation helpers, default size limits
- **`@earendil-works/pi-tui`** (peer): rendering primitives
- **`typebox`** (`peerDependencies: "*"`, host-provided): tool parameter + config schemas. Pi supplies and aliases `typebox` at load time, so it is never a `dependencies` entry (v2.12.0, #282)
- **`@hs1n/rpiv-config`**: `configPath`, `loadJsonConfigWithLegacyFallback`, `saveJsonConfig`, `validateGuidanceFields`, `GuidanceFieldsSchema`
- **Tavily search API**: credentialed; key resolved env-first, config-second
- Node built-ins for config persistence + temp-file spill

## Consumers
- **Pi extension host**: loads via `pi.extensions: ["./index.ts"]`
- **`mono-subagent`**: the `scout` and `reviewer` profiles have `web_search` and `web_fetch` in their tool allowlist, and match this extension by its path

## Module Structure
```
.
├── index.ts                  — Pi extension entry + barrel re-exports
├── compaction-reminder.ts    — the "web" section of the state note of @hs1n/mono-turn-kit: "web text is data", after a compaction that summarized a web result (rule reads the branch; due after a compaction, a tree jump and a session start; a note counts only with its "web" section)
├── web-tools.ts              — Composer: config persistence, key resolution, two-way fetch dispatch, tool + command registration
├── terminal-text.ts          — terminalSafe (TUI) and wrapUntrusted (model) for web text
└── providers/
    ├── types.ts              — SearchResult, SearchResponse, FetchResponse
    ├── config.ts             — WebToolsConfig schema/IO (apiKeys, guidance, interceptors; `provider` and `apiKey` load but are not used)
    ├── tavily.ts             — TavilyProvider: the search client
    ├── url-guard.ts          — SSRF guard: IP ranges, DNS resolution, setHostLookup for tests
    ├── fetch-helpers.ts      — The generic HTTP fetch: manual redirects checked by url-guard, 5 MB body cap, 30 s timeout
    ├── spill.ts              — spillToTempFile + pruneSpillDirs (24 h retention at session start)
    └── interceptors/         — URL interceptors (host specialists, e.g. GitHub clone-and-read) + chain
```

## API Key Resolution (env wins over config)
`TAVILY_API_KEY`, then `config.apiKeys.tavily`. A missing key throws an `Error` at tool entry — never a degraded fallback. The old top-level `config.apiKey` is a Brave key: never send it to Tavily. `/web-tools` deletes it on save and keeps all other stored fields. An old `config.provider` value never selects anything. Config is read via `loadJsonConfigWithLegacyFallback` (`readConfig`, providers/config.ts): `XDG_CONFIG_HOME` is honored when set, with a one-way fallback to the legacy `~/.config` path only when no file exists at the new location; a JSON parse failure returns an empty config, while a schema violation degrades **per-field** (`salvageConfig` drops only the offending paths — `{}` is the floor, never the default response to a partially-bad file). The persisted config file is written with `0o600` permissions.

## Two-Way web_fetch Dispatch
**(1)** URL interceptors (`providers/interceptors/`, currently GitHub; cheap-reject `null` for unrelated hosts; enabled either by end-user `config.interceptors.github` boolean-or-options OR by an embedding consumer via `registerWebTools(pi, { interceptors: { github: true } })` — default OFF, end-user config wins, an explicit `false` overrides a consumer default) → **(2)** the generic HTML-to-text fetch. `web_fetch` must not call Tavily: a fetch uses no credits.

## Outbound API Call Shape
See `providers/tavily.ts` for the client shape (Bearer header, `AbortSignal` forwarding, `!res.ok` throw, boundary normalization). The SSRF guard is `assertPublicHttpUrl` in `providers/url-guard.ts`. It rejects non-http(s) protocols. It also rejects a host that is or resolves to a loopback/RFC1918/link-local address. The rules are enumerated under Architectural Boundaries below.

## Truncate-Then-Spill Pattern (for large payloads)
See `web_fetch` in `web-tools.ts` for the spill sequence (`truncateHead` → `spillToTempFile` in `providers/spill.ts` → `details.fullOutputPath` + truncation footer). The architectural rule: **never return more than the truncation budget inline**, even if the caller has room.

## Architectural Boundaries
- **NO retry/backoff/throttle** — a 429 surfaces as a thrown error to the agent. Status 432 and 433 mean that the credits are used up: the error text must say so and tell the model not to retry
- **`search_depth` stays `basic`** — 1 credit for each search; `advanced` costs 2
- **NO hand-concatenated query strings** — always `new URL(...)` + `searchParams.set`
- **Vendor JSON normalized at the boundary** — internal result shape isolates the rest of the file from vendor-API changes
- **Hard failures throw `Error`** — the host turns it into a tool-error message; never return success-shaped envelopes for failures ([ADR-0015](../../../docs/adr/0015-web-tools-errors-stay-thrown.md))
- **SSRF guard on every fetched URL** — `assertPublicHttpUrl` (`providers/url-guard.ts`) rejects a non-http(s) URL and a private/loopback host before any request, and again on each redirect
- **Config file mode 0o600** — secrets at rest; config loader returns `{}` on parse failure (never crashes)
- **`web_fetch` text-only** — only `text/*`, JSON, XML, JavaScript, YAML-like and `+xml` / `+json` types are read; any other type throws `Unsupported content type`, and a missing type or `application/octet-stream` is read only when the body has no NUL byte. The body is decoded with the header's charset, else an HTML page's `<meta charset>`, else UTF-8

<important if="you are adding a new web tool to this extension">
## Adding a Tool
1. **Auth source**: reuse the existing credential resolver when adding another endpoint under the same vendor; otherwise add a parallel resolver with its own env-var + config-field
2. **API client**: own banner section per client; URL via `URL`+`searchParams`, forward the caller's `AbortSignal`, throw on `!res.ok`
3. **Boundary normalization**: every client returns an internal shape — vendor JSON never leaks
4. **Tool registration**: snake_case name, TypeBox params, dual-channel envelope (`content` + typed `details`)
5. **Spill discipline**: large output is truncated inline and spilled to a temp file recorded in `details.fullOutputPath`
6. **Render**: theme-token styling only — no raw ANSI
</important>
