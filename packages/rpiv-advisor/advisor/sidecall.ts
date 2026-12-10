/**
 * sidecall — the host-version-tolerant surface the advisor uses to make a one-off
 * model call outside the main transcript. It was the rpiv-side-call package
 * until rpiv-advisor became its only consumer.
 *
 * The global dispatch API (`completeSimple` et al.) is on the
 * "@earendil-works/pi-ai/compat" entrypoint, which every supported host
 * (Pi >= 1.8.0) exports. pi-ai resolves at runtime against the HOST's copy
 * (peerDependency "*"), so the import stays dynamic.
 *
 * Two host generations also differ in how credentials reach the call. A current
 * host keeps its canonical `ModelRuntime` behind the extension `ModelRegistry`'s
 * runtime-private `runtime` slot and applies credential-derived request fields
 * itself, so a caller prefers that facade and passes only `{ signal }`. A host
 * without the slot needs the legacy global path, which takes explicit
 * `apiKey`/`headers`. `resolveSideCall` reports which of the two this host takes.
 *
 * `/compat` is documented as temporary (deleted with pi's ModelManager
 * migration); when that lands, this module is the single place to migrate.
 */

import type { Message } from "@earendil-works/pi-ai";

export type CompleteSimpleFn = typeof import("@earendil-works/pi-ai/compat").completeSimple;

/**
 * Which side-call path this host takes, and the callable that path resolves to.
 *
 * `mode` decides the request options a caller passes: a `facade` host applies
 * credential-derived fields (OAuth tokens for keyless providers, GitHub
 * Copilot's OAuth-specific `baseUrl`) inside the runtime, so the caller passes
 * only `{ signal }` — explicit overrides would bypass that resolution. A
 * `global` host takes `apiKey`/`headers` explicitly, which is also why a missing
 * literal API key is fatal only on that path.
 *
 * `completeSimple` is a thunk, deliberately. Three constraints pin this shape:
 * `resolveSideCall` must answer the mode question SYNCHRONOUSLY, because a caller
 * checks it before deciding whether the missing key is fatal; the global import
 * must not run at all when a facade exists; and it must run INSIDE the caller's
 * own error boundary, so a real `/compat` init failure surfaces at the call site.
 */
export interface SideCallDispatch {
	mode: "facade" | "global";
	completeSimple: () => Promise<CompleteSimpleFn>;
}

/**
 * Probe this host's side-call path.
 *
 * The facade lookup is a structural bridge: the launcher's canonical
 * `ModelRuntime` is not on the public extension surface, so it is recognised by
 * the `completeSimple` method the runtime drives its calls through, reading the
 * runtime-private `runtime` slot. Fail-soft — a malformed or private host shape
 * reads as "no facade" and keeps the version-tolerant global fallback. The
 * returned method is bound because `ModelRuntime.completeSimple()` calls other
 * runtime methods through `this`.
 */
export function resolveSideCall(modelRegistry: unknown): SideCallDispatch {
	const facade = facadeCompleteSimple(modelRegistry);
	if (facade) return { mode: "facade", completeSimple: () => Promise.resolve(facade) };
	return { mode: "global", completeSimple: loadCompleteSimple };
}

function facadeCompleteSimple(modelRegistry: unknown): CompleteSimpleFn | undefined {
	try {
		if (modelRegistry === null || typeof modelRegistry !== "object") return undefined;
		const runtime = (modelRegistry as { runtime?: unknown }).runtime;
		if (runtime === null || typeof runtime !== "object") return undefined;
		const completeSimple = (runtime as { completeSimple?: unknown }).completeSimple;
		return typeof completeSimple === "function" ? (completeSimple.bind(runtime) as CompleteSimpleFn) : undefined;
	} catch {
		// A malformed/private host shape should retain the version-tolerant fallback.
		return undefined;
	}
}

/** The legacy global entrypoint: /compat, with a clear error when it does not
 *  expose `completeSimple`. */
async function loadCompleteSimple(): Promise<CompleteSimpleFn> {
	const mod = (await import("@earendil-works/pi-ai/compat")) as { completeSimple?: CompleteSimpleFn };
	const completeSimple = mod.completeSimple;
	if (typeof completeSimple !== "function") {
		throw new Error("pi-ai/compat does not expose completeSimple — unsupported host pi-ai version");
	}
	return completeSimple;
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
