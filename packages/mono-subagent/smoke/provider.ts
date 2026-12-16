/**
 * Smoke-test provider for mono-subagent: a faux model with scripted replies.
 *
 * Loaded by run.mjs with `pi -e`, never by an install (the `pi` manifest names
 * only index.ts). The reply depends on the context. The first user message of
 * the session names a scenario: `SMOKE <scenario>`. The parent dispatches one
 * `Agent` call for it. The child runs the scenario's tool call, then reports
 * the tool result. The parent then reports the `Agent` result. run.mjs checks
 * the printed text and the files. A scenario name with `-x2` (`worker-ok-x2`)
 * makes the parent send two `Agent` calls in one message.
 */

import {
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
	getCurrentSystemPrompt,
	normalizeContext,
} from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** The child's tool call for each scenario. A `worker` scenario dispatches a worker, a `reviewer` scenario dispatches a reviewer, and every other scenario dispatches a scout. */
export const SCENARIOS: Readonly<Record<string, { tool: string; args: Record<string, string> }>> = {
	"worker-push": { tool: "bash", args: { command: "git push origin main" } },
	"worker-ansi-push": { tool: "bash", args: { command: "$'git' push origin main" } },
	"worker-env-alias": {
		tool: "bash",
		args: { command: "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.p GIT_CONFIG_VALUE_0=push git p origin main" },
	},
	"worker-config-alias": { tool: "bash", args: { command: "git config alias.p push && git p origin main" } },
	"worker-rm": { tool: "bash", args: { command: "rm -rf .." } },
	"worker-write": { tool: "write", args: { path: "../escape.txt", content: "x" } },
	"worker-ok": { tool: "bash", args: { command: "echo ok > inside.txt && cat inside.txt" } },
	"worker-slow": { tool: "bash", args: { command: "sleep 6 && echo slow-done" } },
	scout: { tool: "bash", args: { command: "git log --oneline -2" } },
	reviewer: { tool: "read", args: { path: "a.txt" } },
};

/** The most characters of a message the reply quotes. */
const QUOTE_CHARS = 800;

type Context = Parameters<typeof normalizeContext>[0];

function reply(context: Context) {
	const messages = normalizeContext(context).messages as Array<{ role?: string }>;
	const system = getCurrentSystemPrompt(normalizeContext(context).messages) ?? "";
	const last = messages.at(-1);
	const firstUser = JSON.stringify(messages.find((m) => m.role === "user") ?? "");
	const scenario = /SMOKE (\S+?)["\\]/.exec(firstUser)?.[1] ?? "none";
	const isChild = /You are an? (SCOUT|REVIEWER|WORKER) subagent/.test(system);
	if (last?.role !== "user") {
		return fauxAssistantMessage(`${isChild ? "CHILD" : "PARENT"} GOT: ${JSON.stringify(last).slice(0, QUOTE_CHARS)}`);
	}
	if (isChild) {
		const call = SCENARIOS[scenario];
		if (!call) return fauxAssistantMessage("CHILD: no scenario");
		return fauxAssistantMessage(fauxToolCall(call.tool, call.args), { stopReason: "toolUse" });
	}
	// `<scenario>-x2`: two Agent calls in one message, so two run (or ask) at once.
	const base = scenario.replace(/-x2$/, "");
	const subagent_type = base.startsWith("worker") ? "worker" : base.startsWith("reviewer") ? "reviewer" : "scout";
	const call = (n: number) =>
		fauxToolCall("Agent", {
			subagent_type,
			description: `smoke ${base}${scenario.endsWith("-x2") ? ` #${n}` : ""}`,
			prompt: `SMOKE ${base}`,
		});
	const calls = scenario.endsWith("-x2") ? [call(1), call(2)] : [call(1)];
	return fauxAssistantMessage(calls, { stopReason: "toolUse" });
}

export default function (pi: ExtensionAPI) {
	const faux = fauxProvider({ provider: "smoke", models: [{ id: "m" }] });
	faux.setResponses(Array.from({ length: 200 }, () => reply));
	pi.registerProvider(faux.provider);
}
