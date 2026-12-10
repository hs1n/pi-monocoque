/**
 * mono-subagent — a lightweight `Agent` tool with two profiles.
 *
 * `Agent({ subagent_type, description, prompt })` runs the prompt in a child
 * session shaped by the profile (scout | worker — see profiles.ts) and returns
 * the child's final message. The child's model is `agents.<profile>` →
 * `defaults` in models.json, else the parent's current model and thinking level.
 *
 * Concurrency: `scout` calls are read-only, so they run in parallel, at most
 * `maxConcurrency` at a time (models.json, default 6). `worker` calls change
 * the working tree, so they have their own limiter of 1: two workers never run
 * at the same time. A worker does not take a scout slot. Each waiting call
 * reports its queue position through `onUpdate`.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type Static, Type } from "typebox";
import { loadSubagentConfig, profileSelection, type ThinkingLevel } from "./config.js";
import type { AgentPhase, AgentToolDetails } from "./details.js";
import { PROFILE_NAMES, PROFILES, type ProfileName } from "./profiles.js";
import { renderAgentCall, renderAgentResult } from "./render.js";
import { createLimiter, LimiterAbortError, resolveModelKey, runProfile } from "./runner.js";

export type { AgentToolDetails } from "./details.js";

export const TOOL_NAME = "Agent";

/** The most tool names kept in `recentTools`. */
export const RECENT_TOOLS_LIMIT = 5;

/** Calls that may change the working tree at the same time. */
export const WORKER_CONCURRENCY = 1;

const AgentParams = Type.Object({
	subagent_type: Type.Union([Type.Literal("scout"), Type.Literal("worker")] as const, {
		description:
			"Profile: scout (read-only: find, analyse, research, review, verify; cannot run tests) | worker (edit, write, run commands and tests)",
	}),
	description: Type.String({ description: "A 3-5 word label for this dispatch, shown in the UI." }),
	prompt: Type.String({
		description:
			"The complete task. The child sees nothing of this conversation, so include every path, constraint and expected output format. To give it a brief file, name the absolute path and tell it to read the file first.",
	}),
});

// The schema literals must list exactly PROFILE_NAMES; fails to compile on drift.
type _ProfilesInSync = Static<typeof AgentParams>["subagent_type"] extends ProfileName
	? ProfileName extends Static<typeof AgentParams>["subagent_type"]
		? true
		: never
	: never;
const _profilesInSync: _ProfilesInSync = true;

const DESCRIPTION = [
	"Dispatch a subagent in a fresh child session. It sees only `prompt`, works with its profile's tools, and returns its final message.",
	"Profiles:",
	...PROFILE_NAMES.map((p) => `- ${p}: ${PROFILES[p].summary}`),
	"Put several Agent calls in ONE assistant message to run them in parallel. Scouts run in parallel; workers run one at a time, so two workers never change files at once. A subagent cannot dispatch another subagent.",
].join("\n");

/** The error shown when another extension's `Agent` tool shadows this one. */
export const CONFLICT_MESSAGE =
	"mono-subagent: another extension already registered a tool named `Agent`, so Pi uses that tool and not the scout/worker `Agent`. Most often this is @tintinweb/pi-subagents. Fix: run `pi remove npm:@tintinweb/pi-subagents`, then restart Pi.";

type FinalPhase = Extract<AgentPhase, "done" | "error" | "aborted">;

function finish(details: AgentToolDetails, phase: FinalPhase, text: string) {
	const final: AgentToolDetails = { ...details, phase, recentTools: [...details.recentTools] };
	if (phase === "done") return { content: [{ type: "text" as const, text }], details: final };
	return {
		content: [{ type: "text" as const, text }],
		details: { ...final, error: text },
		isError: true,
	};
}

export default function (pi: ExtensionAPI) {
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
	});

	pi.registerTool({
		name: TOOL_NAME,
		label: "Agent",
		description: DESCRIPTION,
		promptSnippet: "Agent: dispatch a scout (read-only research and review) or worker (edits, tests) subagent",
		parameters: AgentParams,
		executionMode: "parallel",
		renderCall: renderAgentCall,
		renderResult: renderAgentResult,
		async execute(_toolCallId, params, signal, onUpdate, ctx) {
			const started = Date.now();
			const profile = PROFILES[params.subagent_type];
			const config = loadSubagentConfig();
			const selection = profileSelection(config, profile.name);
			const details: AgentToolDetails = {
				profile: profile.name,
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
							cwd: ctx.cwd,
							modelRegistry: ctx.modelRegistry,
							model,
							thinking,
							signal,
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
				});
				if (result.stopReason === "aborted")
					return finish(details, "aborted", `${profile.name} subagent was aborted.`);
				if (result.stopReason === "error") {
					return finish(
						details,
						"error",
						`${profile.name} subagent failed: ${result.errorMessage ?? "no response"}`,
					);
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
		},
	});
}
