/**
 * pi-compat — host-version-tolerant model services for a subagent child session.
 *
 * Pi 0.80.8 replaced `createAgentSession({ modelRegistry })` with
 * `createAgentSession({ modelRuntime })`. A newer host IGNORES the old option and
 * builds a fresh `ModelRuntime` from disk per child, so the child silently loses
 * every piece of launcher-only model state: a `pi --api-key` runtime key,
 * providers registered by `-e` CLI extensions or by launcher-only extensions,
 * and — because the default model is picked before the child's own extensions
 * register their providers — a settings default that lives on an extension
 * provider.
 *
 * The launcher's canonical runtime is not on the public extension surface: the
 * extension `ctx.modelRegistry` is a facade holding it in a runtime-private
 * `runtime` slot (0.80.8 → 1.1.x). This structural bridge reads that slot and
 * hands the SAME runtime to the child — Pi's own idiom, where every session a
 * services bundle creates shares `services.modelRuntime`. This package requires
 * Pi 1.8.0 or newer, so there is no `modelRegistry` fallback. rpiv-advisor's `resolveSideCall` (`advisor/sidecall.ts`) is related work,
 * deliberately NOT merged (docs/adr/0002): that resolves a side call's callable
 * via `completeSimple`, this selects a child session's model services via
 * `streamSimple`. If a future host moves the slot, this is the place to migrate.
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

/**
 * Share the launcher's model runtime with a child. If the facade has no runtime
 * slot, return no option, and the host builds its own runtime for the child.
 */
export function childModelServices(modelRegistry: ModelRegistry): ChildModelServices {
	const modelRuntime = getRegistryRuntime(modelRegistry);
	return modelRuntime ? { modelRuntime } : {};
}
