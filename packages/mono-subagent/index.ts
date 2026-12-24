/**
 * mono-subagent — a lightweight `Agent` tool with three profiles.
 *
 * `Agent({ subagent_type, description, prompt })` runs the prompt in a child
 * session shaped by the profile (scout | reviewer | worker — see profiles.ts)
 * and returns the child's final message. The child's model and thinking come
 * from models.json, field by field: `agents.<profile>` → `defaults`, else the
 * parent's current model and thinking level.
 *
 * Concurrency: `scout` and `reviewer` calls are read-only, so they share one
 * limiter of `maxConcurrency` (models.json, default 6). `worker` calls change
 * the working tree, so they have their own limiter of 1: two workers never run
 * at the same time. A worker does not take a read-only slot. Each waiting call
 * reports its queue position through `onUpdate`.
 *
 * Observability: in the TUI, a widget shows one line per dispatch in flight
 * (overview-widget.ts), with its latest tool call and its tokens and cost, and
 * a total for the batch. Each running update carries the last tool calls as
 * one-line summaries (tool-summary.ts) and the running tokens and cost. Each
 * child writes its transcript to a session file under
 * `<agentDir>/subagents/<parent-session-id>/` (transcripts.ts), unless
 * models.json has `subagentTranscripts: false`; the running updates carry its
 * path as soon as the child exists. The `/subagents` command opens an overlay
 * (subagents-overlay.ts) with this session's dispatches and the tail of the
 * selected child's transcript.
 *
 * Confirmation: every profile starts without a question unless `models.json`
 * sets `confirm.<profile>` to `"ask"` or `"deny"` (`confirmWorker` is the
 * legacy key for `worker`). With `"ask"` and no interactive TUI the call is an
 * error result. A `worker` also runs with the worker guard (worker-guard.ts)
 * unless `workerGuard` is false.
 */

import { existsSync } from "node:fs";
import {
	type AgentToolResult,
	type ExtensionAPI,
	type ExtensionContext,
	getAgentDir,
} from "@earendil-works/pi-coding-agent";
import { configPath } from "@hs1n/rpiv-config";
import { type Static, Type } from "typebox";
import {
	CONFIG_FILE,
	CONFIG_NAME,
	type ConfirmMode,
	loadSubagentConfig,
	profileSelection,
	type ThinkingLevel,
} from "./config.js";
import type { AgentPhase, AgentToolDetails } from "./details.js";
import { createDispatchStore } from "./dispatch-state.js";
import { limitAgentOutput, pruneSpillDirs } from "./output-limit.js";
import { AgentOutputSchema } from "./output-schema.js";
import { createOverviewController, hasInteractiveUI } from "./overview-widget.js";
import { PROFILE_NAMES, PROFILES, type ProfileName } from "./profiles.js";
import { renderAgentCall, renderAgentResult } from "./render.js";
import { createLimiter, LimiterAbortError, type RunProfileResult, resolveModelKey, runProfile } from "./runner.js";
import { openSubagentsOverlay, SUBAGENTS_COMMAND } from "./subagents-overlay.js";
import { clipText, oneLine } from "./tool-summary.js";
import { pruneTranscripts, transcriptDir, transcriptsRoot } from "./transcripts.js";

export type { AgentToolDetails } from "./details.js";

export const TOOL_NAME = "Agent";

/** The most tool names kept in `recentTools`, and summaries in `recentCalls`. */
export const RECENT_TOOLS_LIMIT = 5;

/** Calls that may change the working tree at the same time. */
export const WORKER_CONCURRENCY = 1;

const AgentParams = Type.Object({
	subagent_type: Type.Union([Type.Literal("scout"), Type.Literal("reviewer"), Type.Literal("worker")] as const, {
		description:
			"Profile: scout (read-only: find, analyse, research, verify; cannot run tests) | reviewer (read-only: review a diff, plan or claim with severity and evidence; cannot run tests) | worker (edit, write, run commands and tests).",
	}),
	description: Type.String({ description: "A 3-5 word label for this dispatch, shown in the UI." }),
	prompt: Type.String({
		description:
			"The complete task. The child sees nothing of this conversation, so include every path, constraint and expected output format.",
	}),
});

type AgentParamsType = Static<typeof AgentParams>;
type SchemaProfile = AgentParamsType["subagent_type"];

// The schema literals must list exactly PROFILE_NAMES; fails to compile on drift.
type _ProfilesInSync = SchemaProfile extends ProfileName ? (ProfileName extends SchemaProfile ? true : never) : never;
const _profilesInSync: _ProfilesInSync = true;

const DESCRIPTION = [
	"Dispatch a subagent in a fresh child session. It sees only `prompt`, works with its profile's tools, and returns its final message.",
	"Profiles:",
	...PROFILE_NAMES.map((p) => `- ${p}: ${PROFILES[p].summary}`),
	"Put several Agent calls in ONE assistant message to run them in parallel. Scouts and reviewers run in parallel; workers run one at a time, so two workers never change files at once. A subagent cannot dispatch another subagent.",
].join("\n");

export const DEFAULT_PROMPT_SNIPPET =
	"Agent: dispatch a scout or reviewer (read-only research and review) or worker (edits, tests) subagent";

export const DEFAULT_PROMPT_GUIDELINES: string[] = [
	"Use `Agent` for a read-only `scout` to find facts and check claims, a read-only `reviewer` to review a diff, plan or claim, or a `worker` to change files; pick the profile from the job.",
	"Put several independent `Agent` calls in ONE assistant message — scouts and reviewers run in parallel; workers run one at a time.",
	"Each `Agent` child sees only its `prompt`: include every path, constraint and expected output format. A subagent cannot dispatch another subagent.",
];

/** The error shown when another extension's `Agent` tool shadows this one. */
export const CONFLICT_MESSAGE =
	"mono-subagent: another extension already registered a tool named `Agent`, so Pi uses that tool and not the scout/reviewer/worker `Agent`. Most often this is @tintinweb/pi-subagents. Fix: run `pi remove npm:@tintinweb/pi-subagents`, then restart Pi.";

type FinalPhase = Extract<AgentPhase, "done" | "error" | "aborted">;

/** The most prompt characters the worker confirm dialog shows. */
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

/** The text of a profile's confirm dialog. */
export function confirmText(profile: ProfileName, params: Pick<AgentParamsType, "description" | "prompt">) {
	const prompt = params.prompt.trim();
	const shown = clipText(prompt, CONFIRM_PROMPT_CHARS);
	const effect =
		profile === "worker"
			? "A worker can edit files and run commands in this project."
			: `A ${profile} is read-only: it inspects the project and cannot edit files.`;
	return {
		title: `Start a ${profile} subagent: ${oneLine(params.description)}?`,
		message: `${effect}\n\nTask:\n${shown}`,
	};
}

/** The answers of the worker confirm dialog. */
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
 * The "Yes, for this session" answer of one profile. It is restored from the
 * branch's `APPROVAL_ENTRY_TYPE` entries on `session_start`, `session_compact`
 * and `session_tree`, so a `/reload` or a tree jump keeps it. `pending` holds
 * the dialogs of that profile that are open now, so that answer can close the
 * others and let their children start. Each profile keeps its own approval, so
 * a session answer for one profile never silences another.
 */
export interface ProfileApproval {
	allowAll: boolean;
	pending: Set<AbortController>;
}

export function createProfileApproval(): ProfileApproval {
	return { allowAll: false, pending: new Set() };
}

/** One approval state per profile. */
export function createApprovals(): Record<ProfileName, ProfileApproval> {
	const approvals = {} as Record<ProfileName, ProfileApproval>;
	for (const name of PROFILE_NAMES) approvals[name] = createProfileApproval();
	return approvals;
}

/**
 * Rebuild the per-profile session approvals from the current branch: every
 * `APPROVAL_ENTRY_TYPE` entry in it allows its profile. Branches with no entry
 * (a new session, or a branch that never answered) reset every profile to ask
 * again. Unknown or corrupt entries are skipped.
 */
export function restoreApprovals(
	approvals: Record<ProfileName, ProfileApproval>,
	ctx: { sessionManager: { getBranch(): Iterable<unknown> } },
): void {
	for (const name of PROFILE_NAMES) approvals[name].allowAll = false;
	for (const entry of ctx.sessionManager.getBranch()) {
		const e = entry as { type?: unknown; customType?: unknown; data?: unknown };
		if (e.type !== "custom" || e.customType !== APPROVAL_ENTRY_TYPE) continue;
		const profile = (e.data as { profile?: unknown } | null | undefined)?.profile;
		if (typeof profile === "string" && (PROFILE_NAMES as readonly string[]).includes(profile)) {
			approvals[profile as ProfileName].allowAll = true;
		}
	}
}

/**
 * Decide whether a dispatch of `profile` may start. Returns undefined to start,
 * else the final phase and the text of the result. A dialog that the call's
 * signal closes is an abort, not a "no". The dialog is Pi's confirm dialog
 * (title, task, then the answers) with a third answer: "Yes, for this session".
 */
export async function confirmDispatch(
	mode: ConfirmMode,
	profile: ProfileName,
	ctx: Pick<ExtensionContext, "hasUI" | "ui"> & { mode?: string },
	params: Pick<AgentParamsType, "description" | "prompt">,
	signal: AbortSignal | undefined,
	approval: ProfileApproval = createProfileApproval(),
	/** Called when the user picks "Yes, for this session", to persist the answer. */
	onSessionAllow?: () => void,
): Promise<{ phase: "error" | "aborted"; text: string } | undefined> {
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
			onSessionAllow?.();
		} catch {
			// best effort: a failed entry must not block the dispatch
		}
		return undefined;
	}
	// Another dialog's "for this session" closed this one: the worker starts.
	if (answer === undefined && approval.allowAll) return undefined;
	if (dialogError !== undefined) {
		const detail = dialogError instanceof Error ? dialogError.message : String(dialogError);
		return { phase: "error", text: `The ${profile} confirm dialog failed: ${detail}` };
	}
	return answer === CONFIRM_YES ? undefined : { phase: "error", text: confirmDeclinedMessage(profile) };
}

type StructuredContent = NonNullable<AgentToolResult<unknown>["structuredContent"]>;

function toStructuredContent(details: AgentToolDetails): StructuredContent {
	return JSON.parse(JSON.stringify(details)) as StructuredContent;
}

function finish(details: AgentToolDetails, phase: FinalPhase, text: string) {
	const final: AgentToolDetails = {
		...details,
		phase,
		recentTools: [...details.recentTools],
		...(details.recentCalls ? { recentCalls: [...details.recentCalls] } : {}),
	};
	if (phase === "done") {
		return {
			content: [{ type: "text" as const, text }],
			details: final,
			structuredContent: toStructuredContent(final),
		};
	}
	const errorDetails: AgentToolDetails = { ...final, error: text };
	return {
		content: [{ type: "text" as const, text }],
		details: errorDetails,
		structuredContent: toStructuredContent(errorDetails),
		isError: true,
	};
}

/** Where this dispatch writes its transcript, or nothing when transcripts are off. */
export function transcriptTarget(
	enabled: boolean,
	ctx: Pick<ExtensionContext, "sessionManager">,
): { transcriptDir?: string; parentSessionFile?: string } {
	if (!enabled) return {};
	try {
		const parentSessionFile = ctx.sessionManager.getSessionFile();
		// A parent without a session file keeps no transcript, so its children keep none.
		if (!parentSessionFile) return {};
		return {
			transcriptDir: transcriptDir(getAgentDir(), ctx.sessionManager.getSessionId()),
			parentSessionFile,
		};
	} catch {
		return {};
	}
}

/**
 * Record the child's usage in the parent session, so the footer cost, the
 * session totals and the `/session` per-model breakdown count it. Best effort:
 * a host without `appendUsage`, or a throwing one, never fails the dispatch.
 */
export function recordSubagentUsage(
	pi: ExtensionAPI,
	profile: ProfileName,
	description: string,
	fallback: { provider: string; id: string } | undefined,
	result: RunProfileResult,
): void {
	if (!result.usage) return;
	const provider = result.usageProvider ?? fallback?.provider;
	const model = result.usageModel ?? fallback?.id;
	if (!provider || !model) return;
	try {
		pi.appendUsage?.({
			kind: "subagent",
			provider,
			model,
			usage: result.usage,
			note: `${profile}: ${description}`,
		});
	} catch {
		// best effort: usage reporting must never break a dispatch
	}
}

export default function (pi: ExtensionAPI) {
	const dispatches = createDispatchStore();
	const overview = createOverviewController();
	const approvals = createApprovals();
	const readOnlyLimiter = createLimiter(() => loadSubagentConfig().maxConcurrency);
	const limiters: Record<ProfileName, ReturnType<typeof createLimiter>> = {
		scout: readOnlyLimiter,
		reviewer: readOnlyLimiter,
		worker: createLimiter(() => WORKER_CONCURRENCY),
	};

	// Pi keeps the FIRST tool registered under a name. If another extension
	// (most often @tintinweb/pi-subagents) loaded first, its `Agent` shadows this
	// one. `getAllTools()` throws during extension load, so check at session start.
	// Rebuild the session approvals from the branch: a `/reload`, `/compact` or
	// `/tree` jump keeps a "Yes, for this session" answer, and a branch without
	// one asks again. Best effort: a throwing ctx keeps the flags as they are.
	const replayApprovals = (ctx: Parameters<typeof restoreApprovals>[1]) => {
		try {
			restoreApprovals(approvals, ctx);
		} catch {
			// best effort: never break the session
		}
	};

	pi.on("session_start", async (_event, ctx) => {
		replayApprovals(ctx);
		dispatches.clear();
		try {
			const agent = pi.getAllTools().find((t) => t.name === TOOL_NAME);
			if (agent && agent.parameters !== AgentParams) ctx.ui.notify(CONFLICT_MESSAGE, "error");
		} catch {
			// best effort: a failed check must never break the session
		}
		try {
			pruneTranscripts(transcriptsRoot(getAgentDir()), Date.now());
		} catch {
			// best effort: retention must never break the session
		}
		try {
			await pruneSpillDirs();
		} catch {
			// best effort: retention must never break the session
		}
	});

	pi.on("session_compact", async (_event, ctx) => replayApprovals(ctx));
	pi.on("session_tree", async (_event, ctx) => replayApprovals(ctx));

	// The parent turn is over: no dispatch is in flight, so the overview goes.
	pi.on("agent_end", async () => overview.clear());
	pi.on("session_shutdown", async () => overview.dispose());

	pi.registerCommand(SUBAGENTS_COMMAND, {
		description: "Show the live status of Agent dispatches and the tail of the selected child's transcript",
		handler: async (_args, ctx) => {
			await openSubagentsOverlay(ctx, dispatches);
		},
	});

	const guidance = loadSubagentConfig().guidance;
	pi.registerTool<typeof AgentParams, AgentToolDetails>({
		name: TOOL_NAME,
		label: "Agent",
		description: guidance.description ?? DESCRIPTION,
		promptSnippet: guidance.promptSnippet ?? DEFAULT_PROMPT_SNIPPET,
		promptGuidelines: guidance.promptGuidelines ?? DEFAULT_PROMPT_GUIDELINES,
		// readOnly/destructive hints are profile-dependent (scout and reviewer
		// are read-only, worker writes); only the open-world hint is static.
		annotations: { openWorldHint: true },
		outputSchema: AgentOutputSchema,
		parameters: AgentParams,
		executionMode: "parallel",
		renderCall: (args, theme, context) => renderAgentCall(args, theme, context),
		renderResult: (result, options, theme, context) =>
			renderAgentResult(result as AgentToolResult<AgentToolDetails | undefined>, options, theme, context),
		async execute(toolCallId, params, signal, onUpdate, ctx) {
			const result = await dispatch(
				params,
				signal,
				(update) => {
					overview.track(ctx, toolCallId, update.details);
					dispatches.record(toolCallId, update.details);
					onUpdate?.(update);
				},
				ctx,
			);
			overview.track(ctx, toolCallId, result.details);
			dispatches.record(toolCallId, result.details);
			return result;
		},
	});

	async function dispatch(
		params: AgentParamsType,
		signal: AbortSignal | undefined,
		onUpdate: (update: { content: Array<{ type: "text"; text: string }>; details: AgentToolDetails }) => void,
		ctx: ExtensionContext,
	) {
		const started = Date.now();
		const profile = PROFILES[params.subagent_type];
		const details: AgentToolDetails = {
			profile: profile.name,
			description: params.description,
			phase: "queued",
			toolCalls: 0,
			recentTools: [],
			recentCalls: [],
			tokens: { input: 0, output: 0, total: 0 },
			cost: 0,
			durationMs: 0,
		};
		const update = (text: string) => {
			details.durationMs = Date.now() - started;
			onUpdate?.({
				content: [{ type: "text", text }],
				details: {
					...details,
					recentTools: [...details.recentTools],
					recentCalls: [...(details.recentCalls ?? [])],
					tokens: { ...details.tokens },
				},
			});
		};
		const aborted = () => {
			if (details.transcriptPath && !existsSync(details.transcriptPath)) delete details.transcriptPath;
			details.stopReason = "aborted";
			details.queuePosition = undefined;
			details.durationMs = Date.now() - started;
			return finish(details, "aborted", `${profile.name} subagent was aborted.`);
		};
		// An aborted call returns at once, before config, model resolution or a slot.
		if (signal?.aborted) return aborted();

		const config = loadSubagentConfig();
		const selection = profileSelection(config, profile.name);
		const transcript = transcriptTarget(config.subagentTranscripts, ctx);

		let model: ReturnType<typeof resolveModelKey>;
		try {
			model = resolveModelKey(ctx.modelRegistry, selection.model) ?? ctx.model;
		} catch (e) {
			details.stopReason = "error";
			details.durationMs = Date.now() - started;
			return finish(details, "error", e instanceof Error ? e.message : String(e));
		}
		if (!model) {
			details.stopReason = "error";
			details.durationMs = Date.now() - started;
			return finish(details, "error", "No model is selected for this session, and models.json names none.");
		}
		details.model = `${model.provider}/${model.id}`;
		const thinking = selection.thinking ?? (pi.getThinkingLevel() as ThinkingLevel);

		// Ask before the dispatch joins its queue, so the user answers at dispatch
		// time and not when a slot frees up.
		const gate = await confirmDispatch(
			config.confirm[profile.name],
			profile.name,
			ctx,
			params,
			signal,
			approvals[profile.name],
			() => pi.appendEntry(APPROVAL_ENTRY_TYPE, { profile: profile.name }),
		);
		if (gate?.phase === "aborted") return aborted();
		if (gate) {
			details.stopReason = "error";
			details.durationMs = Date.now() - started;
			return finish(details, "error", gate.text);
		}

		try {
			const result = await limiters[profile.name](
				() => {
					details.phase = "running";
					details.queuePosition = undefined;
					update(`${profile.name}: running`);
					return runProfile({
						profile,
						prompt: params.prompt,
						cwd: ctx.cwd,
						modelRegistry: ctx.modelRegistry,
						model,
						thinking,
						signal,
						...transcript,
						workerGuard: config.workerGuard,
						onSession: ({ transcriptPath }) => {
							if (!transcriptPath) return;
							details.transcriptPath = transcriptPath;
							update(`${profile.name}: running · transcript ${transcriptPath}`);
						},
						onToolStart: (toolName, summary) => {
							details.toolCalls++;
							details.recentTools = [...details.recentTools, toolName].slice(-RECENT_TOOLS_LIMIT);
							details.recentCalls = [...(details.recentCalls ?? []), summary].slice(-RECENT_TOOLS_LIMIT);
							update(`${profile.name}: ${summary}`);
						},
						onUsage: (usage) => {
							details.tokens = usage.tokens;
							details.cost = usage.cost;
							update(`${profile.name}: running`);
						},
					});
				},
				signal,
				(ahead) => {
					details.queuePosition = ahead;
					update(`${profile.name}: waiting for a slot (${ahead} ahead)`);
				},
			);
			recordSubagentUsage(pi, profile.name, params.description, model, result);
			Object.assign(details, {
				stopReason: result.stopReason,
				toolCalls: result.toolCalls,
				tokens: result.tokens,
				cost: result.cost,
				durationMs: Date.now() - started,
			});
			// The final result names the transcript only when the file exists.
			if (result.transcriptPath) details.transcriptPath = result.transcriptPath;
			else delete details.transcriptPath;
			if (result.stopReason === "aborted")
				return finish(details, "aborted", `${profile.name} subagent was aborted.`);
			if (result.stopReason === "error") {
				return finish(details, "error", `${profile.name} subagent failed: ${result.errorMessage ?? "no response"}`);
			}
			if (result.stopReason === "length") {
				// The child hit its output token limit: the answer is cut short.
				// Return the partial text, but as an error, so the caller does not
				// act on a truncated result as if it were complete.
				const partial = result.text.trim();
				const message = await limitAgentOutput(
					`${profile.name} subagent stopped at the output token limit; its answer is incomplete.${partial ? `\n\nPartial answer:\n${partial}` : ""}`,
					details,
				);
				return finish(details, "error", message);
			}
			const finalText = await limitAgentOutput(
				result.text.trim() || `${profile.name} subagent returned no text.`,
				details,
			);
			return finish(details, "done", finalText);
		} catch (e) {
			if (e instanceof LimiterAbortError || signal?.aborted) return aborted();
			if (details.transcriptPath && !existsSync(details.transcriptPath)) delete details.transcriptPath;
			details.stopReason = "error";
			details.durationMs = Date.now() - started;
			return finish(
				details,
				"error",
				`${profile.name} subagent failed: ${e instanceof Error ? e.message : String(e)}`,
			);
		}
	}
}
