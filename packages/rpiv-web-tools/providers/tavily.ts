import type { SearchResponse, SearchResult } from "./types.js";

const TAVILY_API_URL = "https://api.tavily.com/search";
export const TAVILY_API_KEY_ENV_VAR = "TAVILY_API_KEY";

// 432: the key or plan limit is used up. 433: the pay-as-you-go limit is used up.
const USAGE_LIMIT_STATUSES = new Set([432, 433]);

interface TavilyRawResponse {
	results?: Array<{ title?: string; url?: string; content?: string }>;
}

function normalizeTavilyResults(raw: TavilyRawResponse): SearchResult[] {
	return (raw.results ?? []).map((r) => ({
		title: r.title ?? "",
		url: r.url ?? "",
		snippet: r.content ?? "",
	}));
}

export class TavilyProvider {
	readonly name = "tavily";
	readonly label = "Tavily";
	readonly envVar = TAVILY_API_KEY_ENV_VAR;

	constructor(private readonly apiKey: string) {}

	/** Throws when the key is missing or cannot be sent as a bearer token. */
	assertConfigured(): void {
		if (!this.apiKey) {
			throw new Error(`${this.envVar} is not set. Run /web-tools to configure, or export the env var.`);
		}
		// fetch puts an invalid header value in its error text, and the model would see the key.
		if (!/^[\x21-\x7e]+$/.test(this.apiKey)) {
			throw new Error(
				`${this.envVar} contains a space, a line break or a non-ASCII character. Run /web-tools to enter the key again, or correct the env var.`,
			);
		}
	}

	async search(query: string, maxResults: number, signal?: AbortSignal): Promise<SearchResponse> {
		this.assertConfigured();

		const res = await fetch(TAVILY_API_URL, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${this.apiKey}`,
			},
			// "basic" costs 1 API credit for each search; "advanced" costs 2.
			body: JSON.stringify({ query, max_results: maxResults, search_depth: "basic" }),
			signal,
		});

		if (!res.ok) {
			const text = await res.text();
			if (USAGE_LIMIT_STATUSES.has(res.status)) {
				throw new Error(
					`${this.label} usage limit reached (${res.status}): the API credits or the plan limit are used up. Do not retry web_search; every search will fail until the limit resets or the user raises it. Tell the user. Details: ${text}`,
				);
			}
			throw new Error(`${this.label} Search API error (${res.status}): ${text}`);
		}

		const raw = (await res.json()) as TavilyRawResponse;
		return { query, results: normalizeTavilyResults(raw) };
	}
}
