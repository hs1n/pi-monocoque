/**
 * rpiv-web-tools — body
 *
 * Provides `web_search` (Tavily) and `web_fetch` (URL interceptors, then a
 * plain HTTP fetch), plus the `/web-tools` slash command that stores the Tavily key.
 *
 * Tavily API key precedence (first wins):
 *   1. The TAVILY_API_KEY environment variable
 *   2. apiKeys.tavily in ~/.config/mono-web-tools/config.json
 */

import type { AgentToolResult, ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import {
	DEFAULT_MAX_BYTES,
	DEFAULT_MAX_LINES,
	formatSize,
	type TruncationResult,
	truncateHead,
} from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { validateGuidanceFields } from "@hs1n/rpiv-config";
import { Type } from "typebox";
import {
	configFileInUse,
	getConfigPath,
	readConfig,
	readConfigForSave,
	type WebToolsConfig,
	writeConfig,
} from "./providers/config.js";
import { fetchViaGenericHtml } from "./providers/fetch-helpers.js";
import { GITHUB_TOKEN_ENV_VAR, getActiveGitHubInterceptor, getInterceptors } from "./providers/interceptors/index.js";
import { spillToTempFile } from "./providers/spill.js";
import { TAVILY_API_KEY_ENV_VAR, TavilyProvider } from "./providers/tavily.js";
import type { FetchResponse, SearchResult } from "./providers/types.js";
import { assertPublicHttpUrl } from "./providers/url-guard.js";
import { terminalSafe, wrapUntrusted } from "./terminal-text.js";

// ---------------------------------------------------------------------------
// Tunables and external surface
// ---------------------------------------------------------------------------

const MIN_SEARCH_RESULTS = 1;
const MAX_SEARCH_RESULTS = 10;
const DEFAULT_SEARCH_RESULTS = 5;

const SEARCH_RESULT_PREVIEW_LIMIT = 5;
const FETCH_PREVIEW_LINE_LIMIT = 15;
const API_KEY_MASK_VISIBLE_CHARS = 4;

const CONFIG_PATH = getConfigPath();

const WEB_TOOLS_COMMAND_NAME = "web-tools";
const SHOW_FLAG = "--show";
const UNSET_LABEL = "(not set)";

// ---------------------------------------------------------------------------
// Config persistence — schema + reader/writer live in providers/config.ts.
// ---------------------------------------------------------------------------

const loadConfig = readConfig;
const saveConfig = writeConfig;

// ---------------------------------------------------------------------------
// Executor guidance — overrides + defaults
// ---------------------------------------------------------------------------

// validateGuidanceFields is now imported from @hs1n/rpiv-config

export const DEFAULT_WEB_SEARCH_DESCRIPTION =
	"Search the web for information. Returns a list of results with titles, URLs, and snippets. Use when you need current information not in your training data.";

export const DEFAULT_WEB_FETCH_DESCRIPTION =
	"Fetch the content of a specific URL. Returns text content for HTML pages (tags stripped), raw text for plain text or JSON. Supports http and https only. Content is truncated to avoid overwhelming the context window.";

export const DEFAULT_WEB_SEARCH_SNIPPET = "Search the web for up-to-date information";
export const DEFAULT_WEB_SEARCH_GUIDELINES: string[] = [
	"Use web_search for information beyond your training data — recent events, current library versions, live API documentation.",
	'Use the current year from "Current date:" in your context when searching for recent information or documentation.',
	'After answering using search results, include a "Sources:" section listing relevant URLs as markdown hyperlinks: [Title](URL). Never skip this.',
	"If no API key is configured, ask the user to run /web-tools before proceeding.",
];

export const DEFAULT_WEB_FETCH_SNIPPET = "Fetch and read content from a specific URL";
export const DEFAULT_WEB_FETCH_GUIDELINES: string[] = [
	"Use web_fetch to read the full content of a specific URL — documentation pages, blog posts, API references found via web_search.",
	"web_fetch is complementary to web_search: search finds URLs, fetch reads them.",
	'After answering using fetched content, include a "Sources:" section with a markdown hyperlink to the fetched URL.',
	"Large responses are truncated and spilled to a temp file — the temp path is reported in the result details.",
];

// ---------------------------------------------------------------------------
// API key resolution + masking
// ---------------------------------------------------------------------------

// A top-level `apiKey` in an old config is a Brave key. It must not go to Tavily.
function configApiKey(config: WebToolsConfig): string | undefined {
	return config.apiKeys?.tavily?.trim() || undefined;
}

function envApiKey(): string | undefined {
	return process.env[TAVILY_API_KEY_ENV_VAR]?.trim() || undefined;
}

function maskApiKey(key: string | undefined): string {
	if (!key) return UNSET_LABEL;
	const head = key.slice(0, API_KEY_MASK_VISIBLE_CHARS);
	const tail = key.slice(-API_KEY_MASK_VISIBLE_CHARS);
	return `${head}...${tail}`;
}

function clampSearchResultCount(requested: number | undefined): number {
	const value = requested ?? DEFAULT_SEARCH_RESULTS;
	return Math.min(Math.max(value, MIN_SEARCH_RESULTS), MAX_SEARCH_RESULTS);
}

// ---------------------------------------------------------------------------
// URL guard
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// web_fetch helpers
// ---------------------------------------------------------------------------

export interface WebSearchDetails {
	query: string;
	backend: string;
	resultCount: number;
	results?: SearchResult[];
}

export interface FetchDetails {
	url: string;
	title?: string;
	contentType?: string;
	contentLength?: number;
	truncation?: TruncationResult;
	fullOutputPath?: string;
}

type StructuredContent = NonNullable<AgentToolResult<unknown>["structuredContent"]>;

function toStructuredContent(details: unknown): StructuredContent {
	return JSON.parse(JSON.stringify(details)) as StructuredContent;
}

const SearchResultOutputSchema = Type.Object({
	title: Type.String(),
	url: Type.String(),
	snippet: Type.String(),
});

export const WebSearchOutputSchema = Type.Object({
	query: Type.String(),
	backend: Type.String(),
	resultCount: Type.Number(),
	results: Type.Optional(Type.Array(SearchResultOutputSchema)),
});

const TruncationOutputSchema = Type.Object({
	content: Type.String(),
	truncated: Type.Boolean(),
	truncatedBy: Type.Union([Type.Literal("lines"), Type.Literal("bytes"), Type.Null()]),
	totalLines: Type.Number(),
	totalBytes: Type.Number(),
	outputLines: Type.Number(),
	outputBytes: Type.Number(),
	lastLinePartial: Type.Boolean(),
	firstLineExceedsLimit: Type.Boolean(),
	maxLines: Type.Number(),
	maxBytes: Type.Number(),
});

export const WebFetchOutputSchema = Type.Object({
	url: Type.String(),
	title: Type.Optional(Type.String()),
	contentType: Type.Optional(Type.String()),
	contentLength: Type.Optional(Type.Number()),
	truncation: Type.Optional(TruncationOutputSchema),
	fullOutputPath: Type.Optional(Type.String()),
});

function formatTruncationFooter(truncation: TruncationResult, tempFile: string): string {
	const truncatedLines = truncation.totalLines - truncation.outputLines;
	const truncatedBytes = truncation.totalBytes - truncation.outputBytes;
	return (
		`\n\n[Content truncated: showing ${truncation.outputLines} of ${truncation.totalLines} lines` +
		` (${formatSize(truncation.outputBytes)} of ${formatSize(truncation.totalBytes)}).` +
		` ${truncatedLines} lines (${formatSize(truncatedBytes)}) omitted.` +
		` Full content saved to: ${tempFile}]` +
		"\nThe saved file holds the same untrusted web content."
	);
}

function formatFetchHeader(url: string, contentType: string): string {
	const lines = [`**Fetched:** ${url}`];
	if (contentType) lines.push(`**Content-Type:** ${contentType}`);
	return `${lines.join("\n")}\n\n`;
}

/** The page wrote its title, so the title goes inside the untrusted block, on one line. */
function formatFetchBody(title: string | undefined, content: string): string {
	const safeTitle = title ? terminalSafe(title).trim() : "";
	return safeTitle ? `**Title:** ${safeTitle}\n\n${content}` : content;
}

// ---------------------------------------------------------------------------
// web_search result rendering
// ---------------------------------------------------------------------------

function formatSearchResultsBody(response: { query: string; results: SearchResult[] }): string {
	let body = "";
	response.results.forEach((r, i) => {
		body += `${i + 1}. **${r.title}**\n   ${r.url}\n   ${r.snippet}\n\n`;
	});
	return `**Search results for "${response.query}":**\n\n${wrapUntrusted("search_results", body.trimEnd())}`;
}

function buildEmptyResultsEnvelope(query: string, providerName: string): AgentToolResult<WebSearchDetails> {
	const details: WebSearchDetails = { query, backend: providerName, resultCount: 0 };
	return {
		content: [{ type: "text" as const, text: `No results found for "${query}".` }],
		details,
		structuredContent: toStructuredContent(details),
	};
}

/**
 * Error results reach a renderer with `isError: true` and an empty `details`
 * object (the host drops details for a thrown error), so the message comes
 * from the content text.
 */
function errorRenderText(
	result: { content?: Array<{ type: string; text?: string }>; isError?: boolean },
	context: { isError?: boolean } | undefined,
	theme: Theme,
): Text | undefined {
	if (result.isError !== true && context?.isError !== true) return undefined;
	const first = result.content?.find((part) => part.type === "text")?.text;
	const message = first?.split("\n")[0]?.trim() || "Request failed";
	return new Text(theme.fg("error", `✗ ${message}`), 0, 0);
}

// ---------------------------------------------------------------------------
// Tool registrars
// ---------------------------------------------------------------------------

export function registerWebSearchTool(pi: ExtensionAPI): void {
	const config = loadConfig();
	const guidance = validateGuidanceFields(config.guidance?.web_search);

	pi.registerTool({
		name: "web_search",
		label: "Web Search",
		description: guidance.description ?? DEFAULT_WEB_SEARCH_DESCRIPTION,
		promptSnippet: guidance.promptSnippet ?? DEFAULT_WEB_SEARCH_SNIPPET,
		promptGuidelines: guidance.promptGuidelines ?? DEFAULT_WEB_SEARCH_GUIDELINES,
		annotations: { readOnlyHint: true, openWorldHint: true },
		outputSchema: WebSearchOutputSchema,
		parameters: Type.Object({
			query: Type.String({
				description: "The search query. Be specific and use natural language.",
			}),
			max_results: Type.Optional(
				Type.Number({
					description: `Maximum number of results to return (${MIN_SEARCH_RESULTS}-${MAX_SEARCH_RESULTS}). Default: ${DEFAULT_SEARCH_RESULTS}.`,
					default: DEFAULT_SEARCH_RESULTS,
					minimum: MIN_SEARCH_RESULTS,
					maximum: MAX_SEARCH_RESULTS,
				}),
			),
		}),

		async execute(_toolCallId, params, signal, onUpdate, _ctx): Promise<AgentToolResult<WebSearchDetails>> {
			const maxResults = clampSearchResultCount(params.max_results);
			const config = loadConfig();
			const provider = new TavilyProvider(envApiKey() ?? configApiKey(config) ?? "");
			// Validate the key before the first progress update: a missing or invalid
			// key must fail before the TUI reports a search that will not happen.
			provider.assertConfigured();

			onUpdate?.({
				content: [{ type: "text", text: `Searching ${provider.label} for: "${params.query}"...` }],
				details: { query: params.query, backend: provider.name, resultCount: 0 },
			});

			const response = await provider.search(params.query, maxResults, signal);

			if (response.results.length === 0) {
				return buildEmptyResultsEnvelope(params.query, provider.name);
			}

			const details: WebSearchDetails = {
				query: params.query,
				backend: provider.name,
				resultCount: response.results.length,
				results: response.results,
			};
			return {
				content: [{ type: "text", text: formatSearchResultsBody(response) }],
				details,
				structuredContent: toStructuredContent(details),
			};
		},

		renderCall(args, theme, _context) {
			let text = theme.fg("toolTitle", theme.bold("WebSearch "));
			text += theme.fg("accent", `"${terminalSafe(String(args.query ?? ""))}"`);
			return new Text(text, 0, 0);
		},

		renderResult(result, { expanded, isPartial }, theme, context) {
			if (isPartial) {
				return new Text(theme.fg("warning", "Searching..."), 0, 0);
			}
			const errorNode = errorRenderText(result, context, theme);
			if (errorNode) return errorNode;
			const details = result.details;
			const count = details?.resultCount ?? 0;
			let text = theme.fg("success", `✓ ${count} result${count !== 1 ? "s" : ""}`);
			if (expanded && details?.results) {
				text += renderSearchResultsPreview(details.results, theme);
			}
			return new Text(text, 0, 0);
		},
	});
}

function renderSearchResultsPreview(results: SearchResult[], theme: Theme): string {
	let text = "";
	for (const r of results.slice(0, SEARCH_RESULT_PREVIEW_LIMIT)) {
		text += `\n  ${theme.fg("dim", `• ${terminalSafe(r.title)}`)}`;
	}
	if (results.length > SEARCH_RESULT_PREVIEW_LIMIT) {
		text += `\n  ${theme.fg("dim", `... and ${results.length - SEARCH_RESULT_PREVIEW_LIMIT} more`)}`;
	}
	return text;
}

export function registerWebFetchTool(pi: ExtensionAPI): void {
	const guidance = validateGuidanceFields(loadConfig().guidance?.web_fetch);

	pi.registerTool({
		name: "web_fetch",
		label: "Web Fetch",
		description: guidance.description ?? DEFAULT_WEB_FETCH_DESCRIPTION,
		promptSnippet: guidance.promptSnippet ?? DEFAULT_WEB_FETCH_SNIPPET,
		promptGuidelines: guidance.promptGuidelines ?? DEFAULT_WEB_FETCH_GUIDELINES,
		annotations: { readOnlyHint: true, openWorldHint: true },
		outputSchema: WebFetchOutputSchema,
		parameters: Type.Object({
			url: Type.String({
				description: "The URL to fetch. Must be http or https.",
			}),
			raw: Type.Optional(
				Type.Boolean({
					description: "If true, return the raw HTML instead of extracted text. Default: false.",
					default: false,
				}),
			),
		}),

		async execute(_toolCallId, params, signal, onUpdate, _ctx): Promise<AgentToolResult<FetchDetails>> {
			const { url, raw = false } = params;
			await assertPublicHttpUrl(url);

			onUpdate?.({
				content: [{ type: "text", text: `Fetching: ${url}...` }],
				details: { url } as FetchDetails,
			});

			// URL interceptors (currently just GitHub) are opt-in URL specialists. Each one
			// returns null for a URL that it does not own; with none enabled the chain is empty.
			let fetchResponse: FetchResponse | undefined;
			for (const interceptor of getInterceptors()) {
				const r = await interceptor.intercept(url, { raw, signal });
				if (r) {
					fetchResponse = r;
					break;
				}
			}
			fetchResponse ??= await fetchViaGenericHtml(url, raw, signal);
			const { text: bodyText, title, contentType, contentLength } = fetchResponse;

			const truncation = truncateHead(bodyText, {
				maxLines: DEFAULT_MAX_LINES,
				maxBytes: DEFAULT_MAX_BYTES,
			});

			const details: FetchDetails = {
				url,
				title,
				contentType,
				contentLength,
			};

			// The footer is Pi's own note, so it goes after the untrusted block: inside
			// it the model would distrust it, and a page could forge one.
			let footer = "";
			if (truncation.truncated) {
				const tempFile = await spillToTempFile(bodyText);
				details.truncation = truncation;
				details.fullOutputPath = tempFile;
				footer = formatTruncationFooter(truncation, tempFile);
			}

			return {
				content: [
					{
						type: "text",
						text:
							formatFetchHeader(url, contentType ?? "") +
							wrapUntrusted("fetched_content", formatFetchBody(title, truncation.content)) +
							footer,
					},
				],
				details,
				structuredContent: toStructuredContent(details),
			};
		},

		renderCall(args, theme, _context) {
			let text = theme.fg("toolTitle", theme.bold("WebFetch "));
			text += theme.fg("accent", terminalSafe(String(args.url ?? "")));
			return new Text(text, 0, 0);
		},

		renderResult(result, { expanded, isPartial }, theme, context) {
			if (isPartial) {
				return new Text(theme.fg("warning", "Fetching..."), 0, 0);
			}
			const errorNode = errorRenderText(result, context, theme);
			if (errorNode) return errorNode;
			const details = result.details;
			let text = theme.fg("success", "✓ Fetched");
			if (details?.title) text += theme.fg("muted", `: ${terminalSafe(details.title)}`);
			if (details?.truncation?.truncated) text += theme.fg("warning", " (truncated)");
			if (expanded) {
				const content = result.content[0];
				if (content?.type === "text") {
					text += renderFetchedContentPreview(content.text, theme, details?.fullOutputPath);
				}
			}
			return new Text(text, 0, 0);
		},
	});
}

function renderFetchedContentPreview(content: string, theme: Theme, fullOutputPath?: string): string {
	const lines = content.split("\n");
	const visible = lines.slice(0, FETCH_PREVIEW_LINE_LIMIT);
	let text = "";
	for (const line of visible) {
		text += `\n  ${theme.fg("dim", terminalSafe(line))}`;
	}
	if (lines.length > FETCH_PREVIEW_LINE_LIMIT) {
		const hint = fullOutputPath
			? `... (full content saved to ${fullOutputPath})`
			: "... (use read tool to see full content)";
		text += `\n  ${theme.fg("muted", hint)}`;
	}
	return text;
}

// ---------------------------------------------------------------------------
// /web-tools command
// ---------------------------------------------------------------------------

function formatShowConfigMessage(current: WebToolsConfig): string {
	const inUse = configFileInUse();
	const fileLine =
		inUse === undefined
			? `  config file: none yet (a save writes ${CONFIG_PATH})`
			: inUse === CONFIG_PATH
				? `  config file: ${CONFIG_PATH}`
				: `  config file: ${inUse} (legacy; the next save moves it to ${CONFIG_PATH})`;
	const lines = ["Web search config:", fileLine];

	const envKey = envApiKey();
	const configKey = configApiKey(current);
	lines.push(
		`  tavily: ${maskApiKey(envKey ?? configKey)} (env: ${maskApiKey(envKey)}, config: ${maskApiKey(configKey)})`,
	);

	lines.push("");
	lines.push("URL interceptors:");
	const githubInterceptor = getActiveGitHubInterceptor();
	if (githubInterceptor) {
		const opts = githubInterceptor.resolvedOptions;
		const token = process.env[GITHUB_TOKEN_ENV_VAR]?.trim();
		lines.push(
			`  github: enabled (${GITHUB_TOKEN_ENV_VAR}: ${maskApiKey(token)}, maxRepoSizeMB: ${opts.maxRepoSizeMB}, clonePath: ${opts.clonePath})`,
		);
	} else {
		lines.push("  github: disabled");
		lines.push('  ↳ enable:  add  "interceptors": { "github": true }   to config.json');
		lines.push('  ↳ disable: set  "interceptors": { "github": false }  to override a consumer-enabled default');
	}

	return lines.join("\n");
}

export function registerWebSearchConfigCommand(pi: ExtensionAPI): void {
	pi.registerCommand(WEB_TOOLS_COMMAND_NAME, {
		description: "Configure the Tavily API key used by web_search",
		handler: async (args, ctx) => {
			if (!ctx.hasUI) {
				ctx.ui?.notify?.(`/${WEB_TOOLS_COMMAND_NAME} requires interactive mode`, "error");
				return;
			}

			const current = loadConfig();

			if (typeof args === "string" && args.includes(SHOW_FLAG)) {
				ctx.ui.notify(formatShowConfigMessage(current), "info");
				return;
			}

			const existingKey = configApiKey(current);
			const input = await ctx.ui.input(
				"Tavily API key",
				existingKey ? `Press Enter to keep current (${maskApiKey(existingKey)}), or type new key` : "...",
			);

			if (input === undefined || input === null) {
				ctx.ui.notify("Web search config unchanged", "info");
				return;
			}

			const trimmed = input.trim();
			const keyToWrite = trimmed || existingKey;
			if (!keyToWrite) {
				ctx.ui.notify("Web search config unchanged", "info");
				return;
			}

			// Save from the file's own fields, not the validated view: a field the
			// schema dropped (a mistyped option) stays for the user to fix.
			const base = readConfigForSave();
			if (base === undefined) {
				ctx.ui.notify(
					`Not saved: ${configFileInUse() ?? CONFIG_PATH} is not valid JSON. Fix it first, or a save would replace your other settings.`,
					"error",
				);
				return;
			}
			const baseKeys =
				base.apiKeys !== null && typeof base.apiKeys === "object" && !Array.isArray(base.apiKeys)
					? (base.apiKeys as Record<string, unknown>)
					: {};
			const toSave = {
				...base,
				provider: "tavily",
				apiKeys: { ...baseKeys, tavily: keyToWrite },
			} as WebToolsConfig;
			delete (toSave as { apiKey?: string }).apiKey;
			if (!saveConfig(toSave)) {
				// Don't lie about persistence — a "Saved …" message followed by an
				// auth error on the next web_search would point the user at the
				// wrong surface (vendor) instead of the actual cause (disk write).
				ctx.ui.notify(`Failed to save Tavily API key to ${CONFIG_PATH} — disk write failed`, "error");
				return;
			}
			ctx.ui.notify(trimmed ? `Saved Tavily API key to ${CONFIG_PATH}` : "Existing Tavily API key kept", "info");
		},
	});
}
