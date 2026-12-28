import type { Message } from "@earendil-works/pi-ai";
import { makeAssistantMessage, makeToolResult, makeUserMessage } from "@hs1n/rpiv-test-utils";
import { describe, expect, it } from "vitest";
import {
	EXECUTOR_PROMPT_HEADER,
	ensureUserTailForAdvisor,
	quoteExecutorSystemMessages,
	stripInflightAdvisorCall,
} from "./advisor/index.js";

describe("stripInflightAdvisorCall", () => {
	it("returns original array for empty messages", () => {
		const msgs: Message[] = [];
		expect(stripInflightAdvisorCall(msgs)).toBe(msgs);
	});

	it("returns original when tail is not an assistant message", () => {
		const msgs = [makeUserMessage("hi")];
		expect(stripInflightAdvisorCall(msgs)).toBe(msgs);
	});

	it("returns original when assistant tail has no advisor toolCall", () => {
		const msgs = [
			makeUserMessage("q"),
			makeAssistantMessage({
				text: "ok",
				toolCalls: [{ id: "c1", name: "web_search", arguments: {} }],
			}),
		];
		expect(stripInflightAdvisorCall(msgs)).toBe(msgs);
	});

	it("drops the tail entirely when advisor is the only content", () => {
		const msgs = [
			makeUserMessage("q"),
			makeAssistantMessage({
				toolCalls: [{ id: "c1", name: "advisor", arguments: {} }],
			}),
		];
		const out = stripInflightAdvisorCall(msgs);
		expect(out).toHaveLength(1);
		expect(out[0].role).toBe("user");
	});

	it("keeps tail with advisor removed when text precedes it", () => {
		const msgs = [
			makeUserMessage("q"),
			makeAssistantMessage({
				text: "thinking...",
				toolCalls: [{ id: "c1", name: "advisor", arguments: {} }],
			}),
		];
		const out = stripInflightAdvisorCall(msgs);
		expect(out).toHaveLength(2);
		const tail = out[1];
		expect(tail.role).toBe("assistant");
		if (tail.role !== "assistant") throw new Error();
		expect(tail.content.some((c) => c.type === "toolCall" && c.name === "advisor")).toBe(false);
		expect(tail.content.some((c) => c.type === "text" && c.text === "thinking...")).toBe(true);
	});

	it("drops pending sibling toolCalls and names them in a note", () => {
		const msgs = [
			makeUserMessage("q"),
			makeAssistantMessage({
				toolCalls: [
					{ id: "c1", name: "web_search", arguments: {} },
					{ id: "c2", name: "advisor", arguments: {} },
					{ id: "c3", name: "todo", arguments: {} },
				],
			}),
		];
		const out = stripInflightAdvisorCall(msgs);
		const tail = out[out.length - 1];
		if (tail.role !== "assistant") throw new Error();
		// No orphan call is left for pi-ai to fill with a synthetic error result.
		expect(tail.content.some((c) => c.type === "toolCall")).toBe(false);
		expect(tail.content.at(-1)).toEqual({
			type: "text",
			text: "(Also called in parallel with advisor, results still pending: web_search, todo.)",
		});
	});

	it("leaves older assistant messages untouched", () => {
		const older = makeAssistantMessage({
			toolCalls: [{ id: "c0", name: "advisor", arguments: {} }],
		});
		const msgs = [
			makeUserMessage("q"),
			older,
			makeUserMessage("q2"),
			makeAssistantMessage({
				toolCalls: [{ id: "c1", name: "advisor", arguments: {} }],
			}),
		];
		const out = stripInflightAdvisorCall(msgs);
		expect(out).toHaveLength(3);
		expect(out[1]).toBe(older);
	});

	it("returns a new array when stripping occurs", () => {
		const msgs = [
			makeUserMessage("q"),
			makeAssistantMessage({
				toolCalls: [{ id: "c1", name: "advisor", arguments: {} }],
			}),
		];
		const out = stripInflightAdvisorCall(msgs);
		expect(out).not.toBe(msgs);
	});
});

describe("ensureUserTailForAdvisor", () => {
	it("returns original on empty input", () => {
		const msgs: Message[] = [];
		expect(ensureUserTailForAdvisor(msgs)).toBe(msgs);
	});

	it("returns original when tail is already user", () => {
		const msgs = [makeAssistantMessage({ text: "old" }), makeUserMessage("q")];
		expect(ensureUserTailForAdvisor(msgs)).toBe(msgs);
	});

	it("returns original when tail is a toolResult", () => {
		const msgs: Message[] = [
			makeUserMessage("q"),
			makeAssistantMessage({ toolCalls: [{ id: "c1", name: "todo", arguments: {} }] }),
			makeToolResult({ toolCallId: "c1", toolName: "todo", text: "done" }),
		];
		expect(ensureUserTailForAdvisor(msgs)).toBe(msgs);
	});

	it("appends a user nudge when tail is assistant", () => {
		const msgs = [makeUserMessage("q"), makeAssistantMessage({ text: "thinking..." })];
		const out = ensureUserTailForAdvisor(msgs);
		expect(out).not.toBe(msgs);
		expect(out).toHaveLength(3);
		const tail = out[out.length - 1];
		expect(tail.role).toBe("user");
		if (tail.role !== "user") throw new Error();
		expect(Array.isArray(tail.content) && tail.content[0]?.type === "text").toBe(true);
	});
});

describe("quoteExecutorSystemMessages", () => {
	const userMessage = { role: "user", content: [{ type: "text", text: "hi" }], timestamp: 0 } as unknown as Message;
	const systemWithTools = {
		role: "system",
		content: [{ type: "text", text: "You are Pi. Call advisor BEFORE substantive work." }],
		sections: { rules: "<rules>use tabs</rules>", old: null },
		timestamp: 5,
		toolsAdded: [{ name: "advisor" }],
		toolsRemoved: [{ name: "bash" }],
	} as unknown as Message;

	it("returns the same array when there is no system message", () => {
		const messages = [userMessage];
		expect(quoteExecutorSystemMessages(messages)).toBe(messages);
	});

	it("re-sends the executor's prompt as a marked user quote without tool deltas", () => {
		const [first, quoted] = quoteExecutorSystemMessages([userMessage, systemWithTools]);
		expect(first).toBe(userMessage);
		expect(quoted).toEqual({
			role: "user",
			content: [
				{
					type: "text",
					text: `${EXECUTOR_PROMPT_HEADER}\n\nYou are Pi. Call advisor BEFORE substantive work.\n\n<rules>use tabs</rules>\n\n(section "old" removed)`,
				},
			],
			timestamp: 5,
		});
	});

	it("drops a system message that only changed the tool loadout", () => {
		const delta = { role: "system", content: [], timestamp: 0, toolsAdded: [{ name: "x" }] } as unknown as Message;
		expect(quoteExecutorSystemMessages([userMessage, delta])).toEqual([userMessage]);
	});
});
