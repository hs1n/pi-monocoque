/**
 * mono-subagent — a lightweight `Agent` tool with four PDCA roles.
 *
 * `Agent({ subagent_type, description, prompt })` runs the prompt in a child
 * session shaped by the role (plan | do | check | act — see roles.ts) and
 * returns the child's final message. Calls in one assistant message run in
 * parallel, capped by `maxConcurrency` in models.json. The child's model is
 * `agents.<role>` → `defaults` in models.json, else the parent's current model
 * and thinking level.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type Static, Type } from "typebox";
import { loadSubagentConfig, roleSelection, type ThinkingLevel } from "./config.js";
import { ROLE_NAMES, ROLES, type RoleName } from "./roles.js";
import { createLimiter, LimiterAbortError, type RunRoleResult, resolveModelKey, runRole } from "./runner.js";

export const TOOL_NAME = "Agent";

export interface AgentToolDetails {
	role: RoleName;
	description: string;
	model?: string;
	stopReason: string;
	toolCalls: number;
	tokens: RunRoleResult["tokens"];
	cost: number;
	durationMs: number;
	error?: string;
}

const AgentParams = Type.Object({
	subagent_type: Type.Union(
		[Type.Literal("plan"), Type.Literal("do"), Type.Literal("check"), Type.Literal("act")] as const,
		{ description: "PDCA role: plan | do | check | act" },
	),
	description: Type.String({ description: "A 3-5 word label for this dispatch, shown in the UI." }),
	prompt: Type.String({
		description:
			"The complete task. The child sees nothing of this conversation, so include every path, constraint and expected output format. To give it a brief file, name the absolute path and tell it to read the file first.",
	}),
});

// The schema literals must list exactly ROLE_NAMES; fails to compile on drift.
type _RolesInSync = Static<typeof AgentParams>["subagent_type"] extends RoleName
	? RoleName extends Static<typeof AgentParams>["subagent_type"]
		? true
		: never
	: never;
const _rolesInSync: _RolesInSync = true;

const DESCRIPTION = [
	"Dispatch a subagent in a fresh child session. It sees only `prompt`, works with its role's tools, and returns its final message.",
	"Roles:",
	...ROLE_NAMES.map((r) => `- ${r}: ${ROLES[r].summary}`),
	"Put several Agent calls in ONE assistant message to run them in parallel. A subagent cannot dispatch another subagent.",
].join("\n");

function fail(details: AgentToolDetails, message: string) {
	return {
		content: [{ type: "text" as const, text: message }],
		details: { ...details, error: message },
		isError: true,
	};
}

export default function (pi: ExtensionAPI) {
	const limit = createLimiter(() => loadSubagentConfig().maxConcurrency);

	pi.registerTool({
		name: TOOL_NAME,
		label: "Agent",
		description: DESCRIPTION,
		promptSnippet: "Agent: dispatch a plan / do / check / act subagent",
		parameters: AgentParams,
		executionMode: "parallel",
		async execute(_toolCallId, params, signal, onUpdate, ctx) {
			const started = Date.now();
			const role = ROLES[params.subagent_type];
			const config = loadSubagentConfig();
			const selection = roleSelection(config, role.name);
			const details: AgentToolDetails = {
				role: role.name,
				description: params.description,
				stopReason: "error",
				toolCalls: 0,
				tokens: { input: 0, output: 0, total: 0 },
				cost: 0,
				durationMs: 0,
			};

			let model: ReturnType<typeof resolveModelKey>;
			try {
				model = resolveModelKey(ctx.modelRegistry, selection.model) ?? ctx.model;
			} catch (e) {
				return fail(details, e instanceof Error ? e.message : String(e));
			}
			if (!model) return fail(details, "No model is selected for this session, and models.json names none.");
			details.model = `${model.provider}/${model.id}`;
			const thinking = selection.thinking ?? (pi.getThinkingLevel() as ThinkingLevel);

			const aborted = () => {
				details.stopReason = "aborted";
				details.durationMs = Date.now() - started;
				return fail(details, `${role.name} subagent was aborted.`);
			};
			// An aborted call never waits for a slot and never starts a child.
			if (signal?.aborted) return aborted();

			try {
				const result = await limit(
					() =>
						runRole({
							role,
							prompt: params.prompt,
							cwd: ctx.cwd,
							modelRegistry: ctx.modelRegistry,
							model,
							thinking,
							signal,
							onToolStart: (toolName) => {
								details.toolCalls++;
								onUpdate?.({
									content: [{ type: "text", text: `${role.name}: ${toolName}` }],
									details: { ...details, durationMs: Date.now() - started },
								});
							},
						}),
					signal,
				);
				Object.assign(details, {
					stopReason: result.stopReason,
					toolCalls: result.toolCalls,
					tokens: result.tokens,
					cost: result.cost,
					durationMs: Date.now() - started,
				});
				if (result.stopReason === "aborted") return fail(details, `${role.name} subagent was aborted.`);
				if (result.stopReason === "error") {
					return fail(details, `${role.name} subagent failed: ${result.errorMessage ?? "no response"}`);
				}
				if (result.stopReason === "length") {
					// The child hit its output token limit: the answer is cut short.
					// Return the partial text, but as an error, so the caller does not
					// act on a truncated result as if it were complete.
					const partial = result.text.trim();
					return fail(
						details,
						`${role.name} subagent stopped at the output token limit; its answer is incomplete.${partial ? `\n\nPartial answer:\n${partial}` : ""}`,
					);
				}
				const text = result.text.trim() || `${role.name} subagent returned no text.`;
				return { content: [{ type: "text", text }], details };
			} catch (e) {
				if (e instanceof LimiterAbortError || signal?.aborted) return aborted();
				details.durationMs = Date.now() - started;
				return fail(details, `${role.name} subagent failed: ${e instanceof Error ? e.message : String(e)}`);
			}
		},
	});
}
