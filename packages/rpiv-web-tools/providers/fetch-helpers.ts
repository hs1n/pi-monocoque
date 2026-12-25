/**
 * Fetch helpers — HTTP client, content-type guards, and HTML-to-text extraction.
 * `fetchViaGenericHtml` is the one-stop entry point that `web_fetch` calls.
 */

import type { FetchResponse } from "./types.js";
import { assertPublicHttpUrl } from "./url-guard.js";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const USER_AGENT = "Mozilla/5.0 (compatible; pi-monocoque/1.0)";
const FETCH_ACCEPT_HEADER = "text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5";
/** Non-`text/*` media types web_fetch reads as text; `+xml` / `+json` suffixes count too. */
const TEXT_APPLICATION_TYPES = new Set([
	"application/json",
	"application/xml",
	"application/javascript",
	"application/ecmascript",
	"application/x-javascript",
	"application/x-ndjson",
	"application/yaml",
	"application/x-yaml",
	"application/toml",
	"application/x-sh",
	"application/sql",
	"application/graphql",
]);
/** Sent for anything; read as text only when the body has no NUL byte. */
const UNTYPED_CONTENT_TYPE = "application/octet-stream";
const HTML_CONTENT_TYPE_TOKEN = "text/html";
/** Redirects followed, each one checked by the SSRF guard. */
export const MAX_REDIRECTS = 5;
/** Bytes of body read at most; the rest is cancelled and the result marked truncated. */
export const MAX_BODY_BYTES = 5 * 1024 * 1024;
/** A fetch that has not finished by then is aborted. */
export const FETCH_TIMEOUT_MS = 30_000;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

// ---------------------------------------------------------------------------
// HTML-to-text extraction
// ---------------------------------------------------------------------------

const SCRIPT_BLOCK_REGEX = /<script[\s\S]*?<\/script>/gi;
const STYLE_BLOCK_REGEX = /<style[\s\S]*?<\/style>/gi;
const NOSCRIPT_BLOCK_REGEX = /<noscript[\s\S]*?<\/noscript>/gi;
const BLOCK_CLOSER_REGEX =
	/<\/(p|div|h[1-6]|li|tr|br|blockquote|pre|section|article|header|footer|nav|details|summary)>/gi;
const SELF_CLOSING_BR_REGEX = /<br\s*\/?>/gi;
const ANY_REMAINING_TAG_REGEX = /<[^>]+>/g;
const TITLE_TAG_REGEX = /<title[^>]*>([\s\S]*?)<\/title>/i;
const NUMERIC_HTML_ENTITY_REGEX = /&#(\d+);/g;
const HORIZONTAL_WHITESPACE_RUN = /[ \t]+/g;
const BLANK_LINE_RUN = /\n{3,}/g;

function stripNonContentBlocks(html: string): string {
	return html.replace(SCRIPT_BLOCK_REGEX, "").replace(STYLE_BLOCK_REGEX, "").replace(NOSCRIPT_BLOCK_REGEX, "");
}

function convertBlockTagsToNewlines(text: string): string {
	return text.replace(BLOCK_CLOSER_REGEX, "\n").replace(SELF_CLOSING_BR_REGEX, "\n");
}

function stripRemainingTags(text: string): string {
	return text.replace(ANY_REMAINING_TAG_REGEX, " ");
}

function decodeHtmlEntities(text: string): string {
	return text
		.replace(/&amp;/g, "&")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&nbsp;/g, " ")
		.replace(NUMERIC_HTML_ENTITY_REGEX, (_, code) => String.fromCharCode(Number(code)));
}

function collapseWhitespace(text: string): string {
	return text.replace(HORIZONTAL_WHITESPACE_RUN, " ").replace(BLANK_LINE_RUN, "\n\n");
}

export function htmlToText(html: string): string {
	let text = stripNonContentBlocks(html);
	text = convertBlockTagsToNewlines(text);
	text = stripRemainingTags(text);
	text = decodeHtmlEntities(text);
	text = collapseWhitespace(text);
	return text.trim();
}

export function extractTitle(html: string): string | undefined {
	const match = html.match(TITLE_TAG_REGEX);
	if (!match) return undefined;
	return decodeHtmlEntities(match[1].replace(ANY_REMAINING_TAG_REGEX, "")).trim() || undefined;
}

// ---------------------------------------------------------------------------
// URL + content-type guards
// ---------------------------------------------------------------------------

export function isHtmlContentType(contentType: string): boolean {
	return contentType.includes(HTML_CONTENT_TYPE_TOKEN);
}

/** The media type of a Content-Type header, lower case, without parameters. */
function mediaType(contentType: string): string {
	return contentType.split(";", 1)[0].trim().toLowerCase();
}

/**
 * Refuse a body that is not text: a PDF, an archive or an image decoded as
 * UTF-8 is noise in the model's context. A missing type and
 * `application/octet-stream` pass here and are checked on the bytes.
 */
export function assertTextContentType(contentType: string): void {
	const type = mediaType(contentType);
	if (type === "" || type === UNTYPED_CONTENT_TYPE) return;
	if (type.startsWith("text/") || TEXT_APPLICATION_TYPES.has(type)) return;
	if (type.endsWith("+xml") || type.endsWith("+json")) return;
	throw new Error(`Unsupported content type: ${contentType}. web_fetch supports text pages only.`);
}

/** The charset a Content-Type header names, if any. */
function headerCharset(contentType: string): string | undefined {
	return contentType.match(/;\s*charset\s*=\s*"?([^";\s]+)/i)?.[1];
}

/** The charset an HTML page declares in its first bytes (`<meta charset>` or http-equiv). */
function metaCharset(head: Uint8Array): string | undefined {
	const text = new TextDecoder("latin1").decode(head);
	return text.match(/<meta[^>]+charset\s*=\s*["']?([\w-]+)/i)?.[1];
}

/** A decoder for `label`, or UTF-8 when the label is unknown. */
function decoderFor(label: string | undefined): { decode(input: Uint8Array): string } {
	try {
		return new TextDecoder(label ?? "utf-8");
	} catch {
		return new TextDecoder("utf-8");
	}
}

// ---------------------------------------------------------------------------
// HTTP fetch
// ---------------------------------------------------------------------------

// Redirects are followed by hand so the SSRF guard checks every hop, not only the first URL.
export function buildFetchRequestInit(signal: AbortSignal | undefined): RequestInit {
	return {
		signal,
		redirect: "manual",
		headers: { "User-Agent": USER_AGENT, Accept: FETCH_ACCEPT_HEADER },
	};
}

export async function fetchUrlOrThrow(url: string, signal: AbortSignal | undefined): Promise<Response> {
	let current = url;
	for (let hop = 0; ; hop++) {
		const res = await fetch(current, buildFetchRequestInit(signal));
		const location = res.headers.get("location");
		if (REDIRECT_STATUSES.has(res.status) && location) {
			await res.body?.cancel().catch(() => {});
			if (hop >= MAX_REDIRECTS) throw new Error(`Too many redirects (more than ${MAX_REDIRECTS}) for ${url}`);
			current = (await assertPublicHttpUrl(new URL(location, current).toString())).toString();
			continue;
		}
		if (!res.ok) {
			throw new Error(`HTTP ${res.status} ${res.statusText} for ${url}`);
		}
		return res;
	}
}

/** The body as text, at most `MAX_BODY_BYTES` of it; a longer body is cancelled, not read. */
export async function readBodyCapped(
	res: Response,
	limit = MAX_BODY_BYTES,
	contentType = "",
): Promise<{ body: string; capped: boolean }> {
	if (!res.body) return { body: "", capped: false };
	const reader = res.body.getReader();
	const chunks: Uint8Array[] = [];
	let read = 0;
	let capped = false;
	while (!capped) {
		const { done, value } = await reader.read();
		if (done) break;
		const room = limit - read;
		const chunk = value.byteLength > room ? value.subarray(0, room) : value;
		chunks.push(chunk);
		read += chunk.byteLength;
		if (value.byteLength > room) capped = true;
	}
	if (capped) await reader.cancel().catch(() => {});
	const bytes = new Uint8Array(read);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	const type = mediaType(contentType);
	if ((type === "" || type === UNTYPED_CONTENT_TYPE) && bytes.subarray(0, 8192).includes(0)) {
		throw new Error(
			`Unsupported content type: ${contentType || "none"}. The body is binary; web_fetch supports text pages only.`,
		);
	}
	// The page's own charset (GBK, Big5, Shift_JIS, …), else UTF-8.
	const label =
		headerCharset(contentType) ?? (isHtmlContentType(type) ? metaCharset(bytes.subarray(0, 2048)) : undefined);
	const body = decoderFor(label).decode(bytes);
	// The cut can fall inside a multi-byte character: drop it rather than show U+FFFD.
	return { body: capped ? body.replace(/\uFFFD$/, "") : body, capped };
}

export async function extractBodyAsText(
	res: Response,
	contentType: string,
	raw: boolean,
): Promise<{ text: string; title?: string }> {
	const { body, capped } = await readBodyCapped(res, MAX_BODY_BYTES, contentType);
	const note = capped ? `\n\n[Response cut at ${MAX_BODY_BYTES} bytes.]` : "";
	if (!raw && isHtmlContentType(contentType)) {
		return { text: htmlToText(body) + note, title: extractTitle(body) };
	}
	return { text: body + note };
}

// One-stop fetch helper. Bundles the quartet — fetchUrlOrThrow → content-type
// assertion → body extraction → FetchResponse envelope.
export async function fetchViaGenericHtml(url: string, raw: boolean, signal?: AbortSignal): Promise<FetchResponse> {
	const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
	const res = await fetchUrlOrThrow(url, signal ? AbortSignal.any([signal, timeout]) : timeout);
	const contentType = res.headers.get("content-type") ?? "";
	assertTextContentType(contentType);
	const { text, title } = await extractBodyAsText(res, contentType, raw);
	const contentLengthHeader = res.headers.get("content-length");
	return {
		text,
		title,
		contentType: contentType || undefined,
		contentLength: contentLengthHeader ? Number(contentLengthHeader) : undefined,
	};
}
