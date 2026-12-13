/**
 * sidecall — the surface the advisor uses to make a one-off model call outside
 * the main transcript. It was the rpiv-side-call package until rpiv-advisor
 * became its only consumer.
 *
 * Every supported host (Pi >= 1.8.0) keeps its canonical `ModelRuntime` behind
 * the extension `ModelRegistry`'s runtime-private `runtime` slot. The runtime
 * applies credential-derived request fields itself, so a caller passes only
 * `{ signal }` and no `apiKey`/`headers`.
 *
 * The runtime is not on the public extension surface. If a future host moves
 * the slot, this module is the single place to migrate.
 */

import type { Message } from "@earendil-works/pi-ai";

export type CompleteSimpleFn = typeof import("@earendil-works/pi-ai/compat").completeSimple;

/**
 * Find this host's runtime facade and return its `completeSimple`.
 *
 * The lookup is a structural bridge: it recognises the runtime by the
 * `completeSimple` method that the runtime drives its calls through. It is
 * fail-soft — a malformed or private host shape returns `undefined`, and the
 * caller reports an unsupported host. The returned method is bound because
 * `ModelRuntime.completeSimple()` calls other runtime methods through `this`.
 */
export function resolveSideCall(modelRegistry: unknown): CompleteSimpleFn | undefined {
	try {
		if (modelRegistry === null || typeof modelRegistry !== "object") return undefined;
		const runtime = (modelRegistry as { runtime?: unknown }).runtime;
		if (runtime === null || typeof runtime !== "object") return undefined;
		const completeSimple = (runtime as { completeSimple?: unknown }).completeSimple;
		return typeof completeSimple === "function" ? (completeSimple.bind(runtime) as CompleteSimpleFn) : undefined;
	} catch {
		// A getter on a private host shape can throw. Read it as "no facade".
		return undefined;
	}
}

/**
 * Drop the executor's callable tool declarations from a copied system message.
 *
 * Pi >= 1.0 records the executor's system prompt and tool loadout in the
 * transcript as `system` messages, and every provider resolves the request's
 * tools from those `toolsAdded`/`toolsRemoved` deltas — so passing `tools: []`
 * alone leaves the executor's tools callable and the side call can stop on
 * `toolUse` with no text (#295). Drop the deltas, keep the prompt text. Returns
 * the input array unchanged when no system message declares tools, and shares
 * each message's `content` by reference otherwise, so prompt-cache prefixes stay
 * byte-stable.
 */
export function stripToolDeclarations(messages: Message[]): Message[] {
	if (!messages.some((m) => m.role === "system" && (m.toolsAdded || m.toolsRemoved))) return messages;
	return messages.map((m) => {
		if (m.role !== "system" || (!m.toolsAdded && !m.toolsRemoved)) return m;
		const { toolsAdded: _added, toolsRemoved: _removed, ...rest } = m;
		return rest;
	});
}
