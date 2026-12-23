# Tool reference

Complete parameter schemas, result envelopes, and failure modes for the two tools
`rpiv-web-tools` registers: `web_search` and `web_fetch`.

Both tools declare an `outputSchema` matching the JSON shape of `details` (absent optional keys
omitted) and return that value as `structuredContent` for programmatic callers. Thrown failures
follow [ADR-0015](../../../docs/adr/0015-web-tools-errors-stay-thrown.md): the host marks them
`isError: true`, and they carry no `structuredContent`.

## `web_search`

Registered as tool name `web_search`, label `Web Search`. Queries the
[Tavily search API](https://docs.tavily.com/documentation/api-reference/endpoint/search) and returns titled results with URLs and snippets. Its host annotations are `{ readOnlyHint: true, openWorldHint: true }`.

### Parameters

```ts
web_search({
  query: string,                    // required — natural-language query
  max_results?: number,             // 1-10, default 5
})
```

The schema declares `minimum: 1`, `maximum: 10` and `default: 5`, so Pi rejects
out-of-range values before `execute` runs. The internal clamp (out-of-range becomes the
nearest bound, omitted becomes `5`) is defensive for direct callers that bypass schema
validation. Each call uses the `basic` search depth, which costs 1 API credit.

### Result

```ts
{
  content: [{ type: "text", text: string }], // "**Search results for \"<query>\":**"
                                             // then a numbered list of
                                             // "**title**\n   url\n   snippet"
  details: {
    query: string,
    backend: string,                         // always "tavily"
    resultCount: number,
    results?: Array<{ title: string, url: string, snippet: string }>,
  }
}
```

When Tavily returns zero results, the envelope collapses to
`content: [{ type: "text", text: 'No results found for "<query>".' }]` with
`details.resultCount = 0` and no `results` array.

### Throws

| Condition | Message shape |
| --- | --- |
| No key | `TAVILY_API_KEY is not set. Run /web-tools to configure, or export the env var.` |
| Status 432 (key or plan limit) or 433 (pay-as-you-go limit) | `Tavily usage limit reached (432): the API credits or the plan limit are used up. Do not retry web_search; …` |
| Any other non-2xx status | `Tavily Search API error (<status>): <body>` |

A throw becomes a tool error (`isError: true`) with the error message as content and
an empty `details` object; the renderer shows `✗ <message>` from the content text.

## `web_fetch`

Registered as tool name `web_fetch`, label `Web Fetch`. Reads an http/https URL
and returns its text. Its host annotations are `{ readOnlyHint: true, openWorldHint: true }`.

### Parameters

```ts
web_fetch({
  url: string,                      // required — http or https only
  raw?: boolean,                    // true → raw response body; default false → text
})
```

### Result

```ts
{
  content: [{ type: "text", text: string }], // header block + body
  details: {
    url: string,
    title?: string,                 // <title> element, when present
    contentType?: string,
    contentLength?: number,         // from the Content-Length header
    truncation?: TruncationResult,  // present only when the body was truncated
    fullOutputPath?: string,        // temp file holding the un-truncated body
  }
}
```

The text content is prefixed with a header block before the body:

```
**Fetched:** <url>
**Title:** <title>              (only when the response has a title)
**Content-Type:** <content-type> (only when the response has a content type)
```

### Dispatch order

`web_fetch` resolves the body through two tiers, first hit wins:

1. **URL interceptors** — currently only the opt-in GitHub interceptor, which
   returns `null` for anything that isn't a github.com code URL. The chain is
   empty when the interceptor is disabled. See
   [github-interceptor.md](github-interceptor.md).
2. **The built-in HTTP + HTML-to-text pipeline** — for every other URL. It needs no API key.

`raw: true` is honoured by tier 2 (raw response instead of extracted text).

### Truncation and spillover

Bodies are truncated to 2000 lines / 50 KB. When truncation occurs the **full**
body is written to a temp file under `$TMPDIR/rpiv-fetch-XXXXXX/content.txt`,
the path is recorded in `details.fullOutputPath`, and a footer is appended to
the content telling the model exactly what was omitted:

```
[Content truncated: showing 64 of 988 lines (3.2 KB of 61.4 KB).
 924 lines (58.2 KB) omitted. Full content saved to: /tmp/rpiv-fetch-Xa0k/content.txt]
```

The model can then read the temp file to recover the rest. At session start, spill directories
older than 24 hours under `$TMPDIR` are removed (best effort). `mono-subagent`'s `Agent` result
spill uses the same 24-hour retention policy — see [its architecture](../../mono-subagent/docs/architecture.md).

### Host guard

`web_fetch` parses the URL and refuses it before any network call when the
protocol is not `http:`/`https:`, or when the host literal falls in a
private/loopback range:

| Class | Refused hosts |
| --- | --- |
| Loopback / unspecified | `localhost`, `*.localhost`, `0.0.0.0/8`, `127.0.0.0/8`, `::1`, `::` |
| RFC 1918 | `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16` |
| Link-local | `169.254.0.0/16` (including cloud metadata at `169.254.169.254`), `fe80::/10` |
| IPv6 unique-local | `fc00::/7` (`fc…`, `fd…`) |

Refusals surface as `Refusing to fetch private/loopback address: <host>`. The
guard runs **before** the interceptor chain, so a private host cannot bypass it
via a github.com-shaped path.

The guard is **host-literal only** — it does not resolve DNS and does not
validate redirects. A public hostname that resolves to a private IP, or a public
URL that 302-redirects to one, still reaches the target. For untrusted
automation environments, layer an egress proxy or firewall on top.

### Throws

Invalid URL, unsupported protocol, a refused private/loopback host, a non-2xx
response, or an `image/` / `video/` / `audio/` content type.
