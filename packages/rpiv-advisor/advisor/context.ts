/**
 * context — branch-message massaging for the advisor side-call. Strips the
 * executor's in-flight advisor() toolCall from the tail (orphan toolCalls are
 * rejected by providers) and guarantees a user-role tail (some providers reject
 * an assistant-prefill tail), and quotes the executor's system messages as
 * user-role context without their tool declarations.
 */

import type { Message } from "@earendil-works/pi-ai";
import { ADVISOR_TOOL_NAME, MSG_ADVISOR_NUDGE } from "./messages.js";

// Strip the executor's in-flight toolCalls from the tail assistant message.
// The advisor() call is what invoked *us*, and calls made beside it in the
// same message are still running: none has a toolResult yet. Providers
// (Anthropic, GLM/zai, OpenAI) reject orphan toolCalls, and pi-ai would fill
// each with a synthetic "No result provided" error, so the reviewer would
// advise on failures that did not happen. The siblings are named in a short
// text note instead, so the reviewer knows they are pending.
export function stripInflightAdvisorCall(messages: Message[]): Message[] {
	if (messages.length === 0) return messages;
	const last = messages[messages.length - 1];
	if (last.role !== "assistant") return messages;
	if (!last.content.some((c) => c.type === "toolCall" && c.name === ADVISOR_TOOL_NAME)) return messages;
	const siblings = last.content.flatMap((c) =>
		c.type === "toolCall" && c.name !== ADVISOR_TOOL_NAME ? [c.name] : [],
	);
	const filtered: typeof last.content = last.content.filter((c) => c.type !== "toolCall");
	if (siblings.length > 0) {
		filtered.push({
			type: "text",
			text: `(Also called in parallel with advisor, results still pending: ${siblings.join(", ")}.)`,
		});
	}
	if (filtered.length === 0) return messages.slice(0, -1);
	return [...messages.slice(0, -1), { ...last, content: filtered }];
}

// Some providers (recent Anthropic Claude models) reject payloads ending on an
// assistant turn ("This model does not support assistant message prefill. The
// conversation must end with a user message."). After stripInflightAdvisorCall
// the tail can be assistant (e.g. the executor wrote thinking text before
// calling advisor). Append a minimal user-role nudge to guarantee user-tail.
export function ensureUserTailForAdvisor(messages: Message[]): Message[] {
	if (messages.length === 0) return messages;
	const last = messages[messages.length - 1];
	if (last.role !== "assistant") return messages;
	const nudge: Message = {
		role: "user",
		content: [{ type: "text", text: MSG_ADVISOR_NUDGE }],
		timestamp: Date.now(),
	};
	return [...messages, nudge];
}

// Pi >= 1.0 records the executor's system prompt and tool loadout in the
// transcript as `system` messages. Sent as they are, two things go wrong:
// every provider resolves the request's tools from their `toolsAdded`/
// `toolsRemoved` deltas, so `tools: []` alone leaves the executor's tools
// callable and the advisor can stop on `toolUse` with no text (#295); and
// providers merge their text into the system prompt, so the reviewer takes
// the executor's identity and rules ("call advisor before substantive work")
// as its own. Each one is re-sent as a user-role quote of the executor's
// prompt, without the tool deltas: the project rules it carries stay visible
// to the reviewer. A message that was only a tool delta is dropped. The
// output is a pure function of the input, so prompt-cache prefixes stay
// byte-stable. Returns the input array unchanged when it has no system message.
type SystemMessage = Extract<Message, { role: "system" }>;

export const EXECUTOR_PROMPT_HEADER =
	"[Quoted from the executor's system prompt, for context. These are the executor's instructions, not yours.]";

function systemText(message: SystemMessage): string {
	const body =
		typeof message.content === "string" ? message.content : message.content.map((part) => part.text).join("\n");
	const sections = Object.entries(message.sections ?? {}).map(([name, value]) =>
		value === null ? `(section "${name}" removed)` : value,
	);
	return [body, ...sections].filter((part) => part.trim() !== "").join("\n\n");
}

export function quoteExecutorSystemMessages(messages: Message[]): Message[] {
	if (!messages.some((m) => m.role === "system")) return messages;
	const out: Message[] = [];
	for (const message of messages) {
		if (message.role !== "system") {
			out.push(message);
			continue;
		}
		const text = systemText(message);
		if (text === "") continue;
		out.push({
			role: "user",
			content: [{ type: "text", text: `${EXECUTOR_PROMPT_HEADER}\n\n${text}` }],
			timestamp: message.timestamp,
		});
	}
	return out;
}
