/**
 * sidecall — the one-off model call outside the main transcript.
 *
 * Pi >= 1.8.0 keeps its canonical `ModelRuntime` behind the extension
 * `ModelRegistry`'s runtime-private `runtime` slot. The runtime applies
 * credential-derived request fields itself, so a caller passes only `{ signal }`
 * and no `apiKey`/`headers`.
 *
 * The runtime is not on the public extension surface. If a future host moves
 * the slot, this module is the single place to migrate. It mirrors the facade
 * lookup in `rpiv-advisor/advisor/sidecall.ts`; the two packages stay
 * independent by design.
 */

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
