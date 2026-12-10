/**
 * mono-subagent — a lightweight `Agent` tool with two profiles.
 *
 * `Agent({ subagent_type, description, prompt })` runs the prompt in a child
 * session shaped by the profile (scout | worker — see profiles.ts) and returns
 * the child's final message. `Agent({ brief, description, prompt })` takes the
 * profile from a named brief and appends the brief's body to the child's system
 * prompt (see briefs.ts). The child's model and thinking come from models.json,
 * field by field: `agents.<brief>` → `agents.<profile>` → `defaults`, else the
 * parent's current model and thinking level.
 *
 * Concurrency: `scout` calls are read-only, so they run in parallel, at most
 * `maxConcurrency` at a time (models.json, default 6). `worker` calls change
 * the working tree, so they have their own limiter of 1: two workers never run
 * at the same time. A worker does not take a scout slot. Each waiting call
 * reports its queue position through `onUpdate`.
 *
 * Observability: in the TUI, a widget shows one line per dispatch in flight
 * (overview-widget.ts). Each child writes its transcript to a session file
 * under `<agentDir>/subagents/<parent-session-id>/` (transcripts.ts), unless
 * models.json has `subagentTranscripts: false`.
 */

import { type ExtensionAPI, type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import { type Static, Type } from "typebox";
import {
	type Brief,
	blockedBriefMessage,
	collectBriefDirs,
	loadBriefs,
	registerBriefCatalog,
	unknownBriefMessage,
} from "./briefs.js";
import { loadSubagentConfig, profileSelection, type ThinkingLevel } from "./config.js";
import type { AgentPhase, AgentToolDetails } from "./details.js";
import { createOverviewController } from "./overview-widget.js";
import { PROFILE_NAMES, PROFILES, type ProfileName } from "./profiles.js";
import { renderAgentCall, renderAgentResult } from "./render.js";
import { createLimiter, LimiterAbortError, resolveModelKey, runProfile } from "./runner.js";
import { pruneTranscripts, transcriptDir, transcriptsRoot } from "./transcripts.js";

export { BRIEF_DIRS_EVENT, type BriefDirsRequest } from "./briefs.js";
export type { AgentToolDetails } from "./details.js";

export const TOOL_NAME = "Agent";

/** The most tool names kept in `recentTools`. */
export const RECENT_TOOLS_LIMIT = 5;

/** Calls that may change the working tree at the same time. */
export const WORKER_CONCURRENCY = 1;

const AgentParams = Type.Object({
	brief: Type.Optional(
		Type.String({
			description:
				"A brief name, for example scope-tracer. The brief sets the profile and gives the child its playbook. An unknown name returns the list of briefs.",
		}),
	),
	subagent_type: Type.Optional(
		Type.Union([Type.Literal("scout"), Type.Literal("worker")] as const, {
			description:
				"Profile, when no brief is given: scout (read-only: find, analyse, research, review, verify; cannot run tests) | worker (edit, write, run commands and tests). With a brief, leave it out or give the brief's profile.",
		}),
	),
	description: Type.String({ description: "A 3-5 word label for this dispatch, shown in the UI." }),
	prompt: Type.String({
		description:
			"The complete task. The child sees nothing of this conversation, so include every path, constraint and expected output format.",
	}),
});

type AgentParamsType = Static<typeof AgentParams>;
type SchemaProfile = NonNullable<AgentParamsType["subagent_type"]>;

// The schema literals must list exactly PROFILE_NAMES; fails to compile on drift.
type _ProfilesInSync = SchemaProfile extends ProfileName ? (ProfileName extends SchemaProfile ? true : never) : never;
const _profilesInSync: _ProfilesInSync = true;

const DESCRIPTION = [
	"Dispatch a subagent in a fresh child session. It sees only `prompt`, works with its profile's tools, and returns its final message.",
	"Profiles:",
	...PROFILE_NAMES.map((p) => `- ${p}: ${PROFILES[p].summary}`),
	"Give `brief` (a brief name) or `subagent_type` (a profile). A brief is a named playbook: it sets the profile and goes into the child's system prompt. Skills name the brief to use. The rules list the available briefs. An unknown brief name returns the list of available briefs with their descriptions.",
	"Put several Agent calls in ONE assistant message to run them in parallel. Scouts run in parallel; workers run one at a time, so two workers never change files at once. A subagent cannot dispatch another subagent.",
].join("\n");

/** The error shown when another extension's `Agent` tool shadows this one. */
export const CONFLICT_MESSAGE =
	"mono-subagent: another extension already registered a tool named `Agent`, so Pi uses that tool and not the scout/worker `Agent`. Most often this is @tintinweb/pi-subagents. Fix: run `pi remove npm:@tintinweb/pi-subagents`, then restart Pi.";

type FinalPhase = Extract<AgentPhase, "done" | "error" | "aborted">;

/** What a call dispatches: a profile, and maybe a brief. */
type DispatchTarget = { profile: ProfileName; brief?: Brief } | { error: string };

/**
 * Resolve `brief` and `subagent_type` into a profile. A brief sets the profile;
 * a `subagent_type` that differs from it is an error, never a silent choice.
 * The brief registry is read here, at dispatch time, so load order never matters.
 */
export function resolveTarget(
	pi: Pick<ExtensionAPI, "events">,
	params: Pick<AgentParamsType, "brief" | "subagent_type">,
	cwd: string,
): DispatchTarget {
	const name = params.brief?.trim();
	if (params.brief !== undefined && !name)
		return { error: "`brief` is blank. Give a brief name, or leave out `brief`." };
	if (!name) {
		if (params.subagent_type) return { profile: params.subagent_type };
		return { error: "Give `brief` (a brief name) or `subagent_type` (scout | worker)." };
	}
	const registry = loadBriefs(collectBriefDirs(pi), cwd);
	const blocked = blockedBriefMessage(name, registry);
	if (blocked) return { error: blocked };
	const brief = registry.briefs.get(name);
	if (!brief) return { error: unknownBriefMessage(name, registry) };
	if (params.subagent_type && params.subagent_type !== brief.profile) {
		return {
			error: `Brief "${brief.name}" runs as \`${brief.profile}\`, but subagent_type is \`${params.subagent_type}\`. Leave out subagent_type, or give \`${brief.profile}\`.`,
		};
	}
	return { profile: brief.profile, brief };
}

function finish(details: AgentToolDetails, phase: FinalPhase, text: string) {
	const final: AgentToolDetails = { ...details, phase, recentTools: [...details.recentTools] };
	if (phase === "done") return { content: [{ type: "text" as const, text }], details: final };
	return {
		content: [{ type: "text" as const, text }],
		details: { ...final, error: text },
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

export default function (pi: ExtensionAPI) {
	const overview = createOverviewController();
	const limiters: Record<ProfileName, ReturnType<typeof createLimiter>> = {
		scout: createLimiter(() => loadSubagentConfig().maxConcurrency),
		worker: createLimiter(() => WORKER_CONCURRENCY),
	};

	// Pi keeps the FIRST tool registered under a name. If another extension
	// (most often @tintinweb/pi-subagents) loaded first, its `Agent` shadows this
	// one. `getAllTools()` throws during extension load, so check at session start.
	pi.on("session_start", async (_event, ctx) => {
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
	});

	// The parent turn is over: no dispatch is in flight, so the overview goes.
	pi.on("agent_end", async () => overview.clear());
	pi.on("session_shutdown", async () => overview.dispose());

	registerBriefCatalog(pi, TOOL_NAME);

	pi.registerTool({
		name: TOOL_NAME,
		label: "Agent",
		description: DESCRIPTION,
		promptSnippet:
			"Agent: dispatch a scout (read-only research and review) or worker (edits, tests) subagent, or a named brief",
		parameters: AgentParams,
		executionMode: "parallel",
		renderCall: renderAgentCall,
		renderResult: renderAgentResult,
		async execute(toolCallId, params, signal, onUpdate, ctx) {
			const result = await dispatch(
				params,
				signal,
				(update) => {
					overview.track(ctx, toolCallId, update.details);
					onUpdate?.(update);
				},
				ctx,
			);
			overview.track(ctx, toolCallId, result.details);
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
		let target: ReturnType<typeof resolveTarget>;
		try {
			target = resolveTarget(pi, params, ctx.cwd);
		} catch (e) {
			target = { error: e instanceof Error ? e.message : String(e) };
		}
		if ("error" in target) {
			const failed: AgentToolDetails = {
				brief: params.brief?.trim() || undefined,
				description: params.description,
				phase: "error",
				toolCalls: 0,
				recentTools: [],
				tokens: { input: 0, output: 0, total: 0 },
				cost: 0,
				durationMs: 0,
				stopReason: "error",
			};
			return finish(failed, "error", target.error);
		}
		const profile = PROFILES[target.profile];
		const config = loadSubagentConfig();
		const selection = profileSelection(config, profile.name, target.brief?.name);
		const transcript = transcriptTarget(config.subagentTranscripts, ctx);
		const details: AgentToolDetails = {
			profile: profile.name,
			...(target.brief ? { brief: target.brief.name } : {}),
			description: params.description,
			phase: "queued",
			toolCalls: 0,
			recentTools: [],
			tokens: { input: 0, output: 0, total: 0 },
			cost: 0,
			durationMs: 0,
		};
		const update = (text: string) => {
			details.durationMs = Date.now() - started;
			onUpdate?.({
				content: [{ type: "text", text }],
				details: { ...details, recentTools: [...details.recentTools], tokens: { ...details.tokens } },
			});
		};

		let model: ReturnType<typeof resolveModelKey>;
		try {
			model = resolveModelKey(ctx.modelRegistry, selection.model) ?? ctx.model;
		} catch (e) {
			details.stopReason = "error";
			return finish(details, "error", e instanceof Error ? e.message : String(e));
		}
		if (!model) {
			details.stopReason = "error";
			return finish(details, "error", "No model is selected for this session, and models.json names none.");
		}
		details.model = `${model.provider}/${model.id}`;
		const thinking = selection.thinking ?? (pi.getThinkingLevel() as ThinkingLevel);

		const aborted = () => {
			details.stopReason = "aborted";
			details.queuePosition = undefined;
			details.durationMs = Date.now() - started;
			return finish(details, "aborted", `${profile.name} subagent was aborted.`);
		};
		// An aborted call never waits for a slot and never starts a child.
		if (signal?.aborted) return aborted();

		try {
			const result = await limiters[profile.name](
				() => {
					details.phase = "running";
					details.queuePosition = undefined;
					update(`${profile.name}: running`);
					return runProfile({
						profile,
						prompt: params.prompt,
						brief: target.brief,
						cwd: ctx.cwd,
						modelRegistry: ctx.modelRegistry,
						model,
						thinking,
						signal,
						...transcript,
						onToolStart: (toolName) => {
							details.toolCalls++;
							details.recentTools = [...details.recentTools, toolName].slice(-RECENT_TOOLS_LIMIT);
							update(`${profile.name}: ${toolName}`);
						},
					});
				},
				signal,
				(ahead) => {
					details.queuePosition = ahead;
					update(`${profile.name}: waiting for a slot (${ahead} ahead)`);
				},
			);
			Object.assign(details, {
				stopReason: result.stopReason,
				toolCalls: result.toolCalls,
				tokens: result.tokens,
				cost: result.cost,
				durationMs: Date.now() - started,
				...(result.transcriptPath ? { transcriptPath: result.transcriptPath } : {}),
			});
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
				return finish(
					details,
					"error",
					`${profile.name} subagent stopped at the output token limit; its answer is incomplete.${partial ? `\n\nPartial answer:\n${partial}` : ""}`,
				);
			}
			return finish(details, "done", result.text.trim() || `${profile.name} subagent returned no text.`);
		} catch (e) {
			if (e instanceof LimiterAbortError || signal?.aborted) return aborted();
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
