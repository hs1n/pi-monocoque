/**
 * approvals — the per-profile confirmation gate of the `Agent` tool.
 *
 * One module owns every part of a dispatch's OK: each profile's session
 * approval, the open dialogs that a session answer or abort closes, the
 * confirm decision (mode allow/deny, interactive UI check, abort), the
 * `custom` session entry that persists "Yes, for this session", and the branch
 * replay on `session_start`, `session_compact` and `session_tree`. The confirm
 * path writes its own entry, so a caller cannot forget to persist an answer
 * and cannot pass a different approval object.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { configPath } from "@hs1n/rpiv-config";
import { CONFIG_FILE, CONFIG_NAME, type ConfirmMode } from "./config.js";
import { PROFILE_NAMES, type ProfileName } from "./details.js";
import { hasInteractiveUI } from "./overview-widget.js";
import { clipText, oneLine, terminalText } from "./tool-summary.js";

/** The most prompt characters the confirm dialog shows. */
const CONFIRM_PROMPT_CHARS = 600;

/** The models.json path the error hints name (honors `XDG_CONFIG_HOME`). */
const MODELS_PATH = configPath(CONFIG_NAME, CONFIG_FILE);

/** The error of `confirm.<profile>: "ask"` when there is no interactive TUI to ask in. */
export function confirmNoUiMessage(profile: ProfileName): string {
	return `A ${profile} subagent needs the user's OK first (models.json "confirm": {"${profile}": "ask"}), but this session has no interactive UI to ask in (print, json or RPC mode). To let ${profile} subagents start without a question, set "confirm" for ${profile} to "allow" in ${MODELS_PATH}. Do not retry this call; do the change yourself or ask the user.`;
}

/** The error of `confirm.<profile>: "deny"`. */
export function confirmDenyMessage(profile: ProfileName): string {
	return `The ${profile} subagent is turned off (models.json "confirm": {"${profile}": "deny"}). Do the change yourself, or ask the user to set it to "ask" or "allow".`;
}

/** The error when the user says no in the confirm dialog. */
export function confirmDeclinedMessage(profile: ProfileName): string {
	return `The user declined this ${profile} subagent. Do not dispatch it again; ask the user how to go on.`;
}

/** The fields of a dispatch that the confirm dialog shows. */
export interface ConfirmParams {
	description: string;
	prompt: string;
}

/** The text of a profile's confirm dialog. */
export function confirmText(profile: ProfileName, params: ConfirmParams) {
	const prompt = terminalText(params.prompt).trim();
	const length = Array.from(prompt).length;
	// The user approves the whole task, so say plainly how much of it is not on screen.
	const shown =
		length > CONFIRM_PROMPT_CHARS
			? `${clipText(prompt, CONFIRM_PROMPT_CHARS)}\n[${length - CONFIRM_PROMPT_CHARS + 1} more characters of the task are not shown]`
			: prompt;
	const effect =
		profile === "worker"
			? "A worker can edit files and run commands in this project."
			: `A ${profile} is read-only: it inspects the project and cannot edit files.`;
	return {
		title: `Start a ${profile} subagent: ${oneLine(params.description)}?`,
		message: `${effect}\n\nTask:\n${shown}`,
	};
}

/** The answers of the confirm dialog. */
export const CONFIRM_YES = "Yes";
export const CONFIRM_YES_SESSION = "Yes, for this session";
export const CONFIRM_NO = "No";

/**
 * The custom session entry that carries a "Yes, for this session" answer, so a
 * `/reload`, `/compact` or `/tree` jump restores it from the branch instead of
 * asking again. It is not sent to the LLM.
 */
export const APPROVAL_ENTRY_TYPE = "mono-subagent-approval";

/** Shown once when the user allows a profile for the rest of the session. */
export function confirmSessionNotice(profile: ProfileName): string {
	return `${profile} subagents start without asking until this session ends. A new session asks again.`;
}

/**
 * The "Yes, for this session" answer of one profile. `pending` holds the
 * dialogs of that profile that are open now, so that answer can close the
 * others and let their children start. Each profile keeps its own approval, so
 * a session answer for one profile never silences another.
 */
interface ProfileApproval {
	allowAll: boolean;
	pending: Set<AbortController>;
}

type ConfirmContext = Pick<ExtensionContext, "hasUI" | "ui"> & { mode?: string };
type BranchContext = { sessionManager: { getBranch(): Iterable<unknown> } };

/** The gate result when a dispatch must not start, else `undefined`. */
export interface ConfirmGate {
	phase: "error" | "aborted";
	text: string;
}

/** The module interface: register the replay hooks once, then confirm dispatches. */
export interface Approvals {
	/** Register the branch replay handlers for session_start, session_compact and session_tree. */
	attach(pi: ExtensionAPI): void;
	/**
	 * Decide whether a dispatch of `profile` may start. Returns undefined to
	 * start, else the final phase and the text of the result. A dialog that the
	 * call's signal closes is an abort, not a "no". "Yes, for this session" is
	 * persisted as a session entry here.
	 */
	confirm(
		mode: ConfirmMode,
		profile: ProfileName,
		ctx: ConfirmContext,
		params: ConfirmParams,
		signal?: AbortSignal,
	): Promise<ConfirmGate | undefined>;
}

/**
 * Rebuild the per-profile session approvals from the current branch: every
 * `APPROVAL_ENTRY_TYPE` entry in it allows its profile. Branches with no entry
 * (a new session, or a branch that never answered) reset every profile to ask
 * again. Unknown or corrupt entries are skipped.
 */
function restoreApprovals(state: Record<ProfileName, ProfileApproval>, ctx: BranchContext): void {
	for (const name of PROFILE_NAMES) state[name].allowAll = false;
	for (const entry of ctx.sessionManager.getBranch()) {
		const e = entry as { type?: unknown; customType?: unknown; data?: unknown };
		if (e.type !== "custom" || e.customType !== APPROVAL_ENTRY_TYPE) continue;
		const profile = (e.data as { profile?: unknown } | null | undefined)?.profile;
		if (typeof profile === "string" && (PROFILE_NAMES as readonly string[]).includes(profile)) {
			state[profile as ProfileName].allowAll = true;
		}
	}
}

export function createApprovals(): Approvals {
	const state = {} as Record<ProfileName, ProfileApproval>;
	for (const name of PROFILE_NAMES) state[name] = { allowAll: false, pending: new Set() };
	let api: ExtensionAPI | undefined;

	const replay = (ctx: BranchContext) => {
		try {
			restoreApprovals(state, ctx);
		} catch {
			// best effort: never break the session
		}
	};

	return {
		attach(extension) {
			api = extension;
			extension.on("session_start", async (_event, ctx) => replay(ctx));
			extension.on("session_compact", async (_event, ctx) => replay(ctx));
			extension.on("session_tree", async (_event, ctx) => replay(ctx));
		},
		async confirm(mode, profile, ctx, params, signal) {
			if (!api) throw new Error("mono-subagent approvals: attach(pi) must be called before confirm");
			const approval = state[profile];
			if (signal?.aborted) return { phase: "aborted", text: `${profile} subagent was aborted.` };
			if (mode === "allow") return undefined;
			if (mode === "deny") return { phase: "error", text: confirmDenyMessage(profile) };
			if (!hasInteractiveUI(ctx)) return { phase: "error", text: confirmNoUiMessage(profile) };
			if (approval.allowAll) return undefined;
			const { title, message } = confirmText(profile, params);
			// One controller per dialog: the call's abort and a "for this session" answer
			// in another dialog both close it.
			const dialog = new AbortController();
			const onAbort = () => dialog.abort();
			signal?.addEventListener("abort", onAbort, { once: true });
			approval.pending.add(dialog);
			let answer: string | undefined;
			let dialogError: unknown;
			try {
				answer = await ctx.ui.select(`${title}\n${message}`, [CONFIRM_YES, CONFIRM_YES_SESSION, CONFIRM_NO], {
					signal: dialog.signal,
					blockedKind: "permission",
				});
			} catch (e) {
				dialogError = e;
				answer = undefined;
			} finally {
				approval.pending.delete(dialog);
				signal?.removeEventListener("abort", onAbort);
			}
			if (signal?.aborted) return { phase: "aborted", text: `${profile} subagent was aborted.` };
			if (answer === CONFIRM_YES_SESSION) {
				approval.allowAll = true;
				for (const other of approval.pending) other.abort();
				try {
					ctx.ui.notify(confirmSessionNotice(profile), "info");
				} catch {
					// best effort
				}
				try {
					api.appendEntry(APPROVAL_ENTRY_TYPE, { profile });
				} catch {
					// best effort: a failed entry must not block the dispatch
				}
				return undefined;
			}
			// Another dialog's "for this session" closed this one: the child starts.
			if (answer === undefined && approval.allowAll) return undefined;
			if (dialogError !== undefined) {
				const detail = dialogError instanceof Error ? dialogError.message : String(dialogError);
				return { phase: "error", text: `The ${profile} confirm dialog failed: ${detail}` };
			}
			return answer === CONFIRM_YES ? undefined : { phase: "error", text: confirmDeclinedMessage(profile) };
		},
	};
}
