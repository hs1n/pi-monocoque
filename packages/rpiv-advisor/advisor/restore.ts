/**
 * restore — session_start restoration. Loads persisted config, re-applies the
 * model/effort selection + blocklist, activates the tool when not blocked, and
 * announces once per process. Wired via registerAdvisorSessionStart.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { modelKey, parseModelKey } from "@hs1n/rpiv-config";
import { loadAdvisorConfig, validateDisabledForModels } from "./config.js";
import { reconcileAdvisorTool } from "./handlers.js";
import { getAdvisorRuntimeState } from "./inventory.js";
import { EFFORT_ORDINAL, errModelUnavailable, msgAdvisorRestored, msgAdvisorRestoredInactive } from "./messages.js";
import { isExecutorBlocked, setDisabledForModels } from "./policy.js";
import { setAdvisorEffort, setAdvisorModel } from "./state.js";

/**
 * "Already announced" latch. Pi fires `session_start` for every session
 * including programmatic spawns (subagents, batch ops, any extension's
 * `newSession` call). State mutation belongs on every fire; the user-facing
 * announcement does NOT — repeating it per spawned session just spams the
 * status line. It lives on the process-wide runtime state, not in this
 * module: Pi loads a fresh copy of the module on /new, /resume and /fork.
 * Test-resettable via `__resetAdvisorAnnounced()`.
 */
export function __resetAdvisorAnnounced(): void {
	getAdvisorRuntimeState().restoreAnnounced = false;
}

export function restoreAdvisorState(ctx: ExtensionContext, pi: ExtensionAPI): void {
	const config = loadAdvisorConfig();

	setDisabledForModels(validateDisabledForModels(config.disabledForModels));

	// No usable advisor model → clear in-memory selection, then strip the tool
	// (and its prompt block) from the active set. Clearing state mirrors the
	// /advisor disable path (command.ts applyDisable): `selectedAdvisor` is
	// module-level and persists across session_start fires, so leaving it stale
	// would let the per-turn before_agent_start strip read a truthy model and
	// re-add the very tool we just stripped (e.g. a configured model removed
	// from the registry mid-process). The tool is registered active-by-default
	// at load, so its promptSnippet/promptGuidelines otherwise linger in the
	// base system prompt even though every advisor() call would fail with
	// ERR_NO_MODEL. See issue #72.
	//
	// The strip itself waits for before_agent_start, which reconciles before
	// every run. On /resume, -c and /reload Pi restores the transcript's tool
	// loadout and keeps tools that have not registered yet (an MCP server still
	// connecting) pending; turning off a restored tool here would drop them.
	// Pi drops whatever is still pending at run start anyway.
	const deactivate = (): void => {
		setAdvisorModel(undefined);
		setAdvisorEffort(undefined);
	};

	if (!config.modelKey) {
		deactivate();
		return;
	}

	const parsed = parseModelKey(config.modelKey);
	if (!parsed) {
		deactivate();
		return;
	}

	const notifyOnce = (msg: string, level: "info" | "warning" | "error"): void => {
		const runtime = getAdvisorRuntimeState();
		if (!ctx.hasUI || runtime.restoreAnnounced) return;
		ctx.ui.notify(msg, level);
		runtime.restoreAnnounced = true;
	};

	const model = ctx.modelRegistry.find(parsed.provider, parsed.modelId);
	if (!model) {
		deactivate();
		notifyOnce(errModelUnavailable(config.modelKey), "warning");
		return;
	}

	setAdvisorModel(model);
	// Overwrite — never merge — the in-memory effort with the persisted value.
	// "Model present, effort absent" is a first-class persisted state (the
	// /advisor Esc and off choices both save it), and another process can
	// remove the field from the shared advisor.json mid-session; a guarded set
	// here would leave a stale module-level effort feeding `reasoning` on every
	// advisor call. A hand-edited value unknown to EFFORT_ORDINAL is dropped
	// with a warning rather than restored and sent as `reasoning`.
	let effort = config.effort;
	if (effort !== undefined && !EFFORT_ORDINAL.includes(effort)) {
		console.warn(
			`[mono-advisor] advisor.json: unknown effort "${effort}" — ignoring (valid values: ${EFFORT_ORDINAL.join(", ")})`,
		);
		effort = undefined;
	}
	setAdvisorEffort(effort);

	if (isExecutorBlocked(ctx, pi.getThinkingLevel())) {
		// Stripped by before_agent_start, for the reason given at `deactivate`.
		const advisorLabel = modelKey(model);
		notifyOnce(msgAdvisorRestoredInactive(advisorLabel, effort), "info");
		return;
	}

	reconcileAdvisorTool(pi, ctx, { active: true });
	notifyOnce(msgAdvisorRestored(modelKey(model), effort), "info");
}

export function registerAdvisorSessionStart(pi: ExtensionAPI): void {
	pi.on("session_start", async (_event, ctx) => {
		restoreAdvisorState(ctx, pi);
	});
}
