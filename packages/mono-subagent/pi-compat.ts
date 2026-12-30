/**
 * pi-compat — host-version-tolerant model services for a subagent child session.
 *
 * The child's `createAgentSession` takes the host's `ModelRuntime`. Without it,
 * the host builds a fresh `ModelRuntime` from disk per child, so the child
 * silently loses every piece of launcher-only model state: a `pi --api-key`
 * runtime key, providers registered by `-e` CLI extensions or by launcher-only
 * extensions, and — because the default model is picked before the child's own
 * extensions register their providers — a settings default that lives on an
 * extension provider.
 *
 * The launcher's canonical runtime is not on the public extension surface: the
 * extension `ctx.modelRegistry` is a facade holding it in a runtime-private
 * `runtime` slot. This structural bridge reads that slot and hands the SAME
 * runtime to the child — Pi's own idiom, where every session a services bundle
 * creates shares `services.modelRuntime`. This package requires Pi 1.8.0 or
 * newer, so there is no legacy `modelRegistry` fallback. If a future host moves
 * the slot, this is the place to migrate.
 */

import type { CreateAgentSessionOptions, ModelRegistry, ModelRuntime } from "@earendil-works/pi-coding-agent";

/** The model-service option a child's `createAgentSession` call receives. */
export type ChildModelServices = Pick<CreateAgentSessionOptions, "modelRuntime">;

/**
 * The launcher's canonical `ModelRuntime` behind the extension `ModelRegistry`
 * facade, or undefined on a host without one. Recognised structurally by the
 * `streamSimple` method `createAgentSession` drives every request through.
 * Fail-soft: a malformed/private host shape reads as "no runtime".
 */
export function getRegistryRuntime(modelRegistry: unknown): ModelRuntime | undefined {
	try {
		if (modelRegistry === null || typeof modelRegistry !== "object") return undefined;
		const runtime = (modelRegistry as { runtime?: unknown }).runtime;
		if (runtime === null || typeof runtime !== "object") return undefined;
		return typeof (runtime as { streamSimple?: unknown }).streamSimple === "function"
			? (runtime as ModelRuntime)
			: undefined;
	} catch {
		return undefined;
	}
}

/** The warning when the facade has no runtime slot. It names what each child loses. */
export const MISSING_RUNTIME_WARNING =
	"mono-subagent: this Pi host does not expose the launcher's model runtime, so each subagent child builds its own from disk. A child does not get a `pi --api-key` key, the providers of `-e` or launcher-only extensions, or a settings default model on such a provider.";

/** True after the missing-runtime warning: it shows once per process, not once per dispatch. */
let warnedMissingRuntime = false;

/**
 * Share the launcher's model runtime with a child. If the facade has no runtime
 * slot, return no option, and the host builds its own runtime for the child.
 * That case warns once per process through `console.warn`, the same path as the
 * config warnings of this package.
 */
export function childModelServices(modelRegistry: ModelRegistry): ChildModelServices {
	const modelRuntime = getRegistryRuntime(modelRegistry);
	if (modelRuntime) return { modelRuntime };
	if (!warnedMissingRuntime) {
		warnedMissingRuntime = true;
		console.warn(MISSING_RUNTIME_WARNING);
	}
	return {};
}
