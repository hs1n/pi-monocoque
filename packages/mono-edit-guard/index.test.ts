import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { BeforeAgentStartEvent, ToolCallEvent } from "@earendil-works/pi-coding-agent";
import { configPath } from "@hs1n/rpiv-config";
import { createMockPi } from "@hs1n/rpiv-test-utils";
import { beforeEach, describe, expect, it } from "vitest";
import { loadEditGuardLimits } from "./config.js";
import register from "./index.js";

type Handler = (event: ToolCallEvent) => Promise<{ block?: boolean; reason?: string } | undefined>;
type BeforeHandler = (event: BeforeAgentStartEvent) => Promise<void>;

const CONFIG = configPath("mono-edit-guard", "config.json");

function writeConfig(data: unknown): void {
	mkdirSync(dirname(CONFIG), { recursive: true });
	writeFileSync(CONFIG, JSON.stringify(data));
}

function toolCall(toolName: string, input: Record<string, unknown>): ToolCallEvent {
	return { toolName, toolCallId: "call-1", input } as unknown as ToolCallEvent;
}

function registerHooks() {
	const { pi, captured } = createMockPi();
	register(pi);
	const toolCallHandlers = captured.events.get("tool_call") ?? [];
	const beforeHandlers = captured.events.get("before_agent_start") ?? [];
	expect(toolCallHandlers).toHaveLength(1);
	expect(beforeHandlers).toHaveLength(1);
	return {
		before: beforeHandlers[0] as BeforeHandler,
		toolCall: toolCallHandlers[0] as Handler,
	};
}

function handler(): Handler {
	return registerHooks().toolCall;
}

function beforeEvent(guidelines: string[] = []): BeforeAgentStartEvent {
	return { systemPromptOptions: { promptGuidelines: guidelines } } as unknown as BeforeAgentStartEvent;
}

const lines = (count: number) => Array.from({ length: count }, (_, i) => `line ${i}`).join("\n");

describe("loadEditGuardLimits", () => {
	beforeEach(() => {
		writeConfig({});
	});

	it("returns the defaults without a config file", () => {
		expect(loadEditGuardLimits()).toEqual({ maxEditLines: 150, maxWriteLines: 400, maxRepeatedLines: 8 });
	});

	it("reads valid overrides", () => {
		writeConfig({ maxEditLines: 20, maxWriteLines: 30, maxRepeatedLines: 4 });
		expect(loadEditGuardLimits()).toEqual({ maxEditLines: 20, maxWriteLines: 30, maxRepeatedLines: 4 });
	});

	it("falls back per key for a non-integer or non-positive value", () => {
		writeConfig({ maxEditLines: "20", maxWriteLines: 0, maxRepeatedLines: 2.5 });
		expect(loadEditGuardLimits()).toEqual({ maxEditLines: 150, maxWriteLines: 400, maxRepeatedLines: 8 });
	});
});

describe("before_agent_start hook", () => {
	it("adds a guideline with the current limits", async () => {
		writeConfig({ maxEditLines: 20, maxWriteLines: 30, maxRepeatedLines: 4 });
		const event = beforeEvent();
		await registerHooks().before(event);
		expect(event.systemPromptOptions.promptGuidelines).toHaveLength(1);
		expect(event.systemPromptOptions.promptGuidelines[0]).toContain("at most 20 lines");
		expect(event.systemPromptOptions.promptGuidelines[0]).toContain("at most 30 lines");
	});

	it("keeps existing guidelines and does not duplicate its own", async () => {
		const event = beforeEvent(["Existing rule."]);
		const { before } = registerHooks();
		await before(event);
		await before(event);
		expect(event.systemPromptOptions.promptGuidelines).toHaveLength(2);
		expect(event.systemPromptOptions.promptGuidelines[0]).toBe("Existing rule.");
	});
});

describe("tool_call hook", () => {
	it("blocks an oversized edit call", async () => {
		writeConfig({ maxEditLines: 2 });
		const result = await handler()(toolCall("edit", { path: "a.ts", edits: [{ newText: lines(3) }] }));
		expect(result).toMatchObject({ block: true });
		expect(result?.reason).toContain("one edit replacement is 3 lines");
	});

	it("blocks an oversized write call", async () => {
		writeConfig({ maxWriteLines: 2 });
		const result = await handler()(toolCall("write", { path: "a.ts", content: lines(3) }));
		expect(result).toMatchObject({ block: true });
		expect(result?.reason).toContain("one write replacement is 3 lines");
	});

	it("allows an edit call under the limits", async () => {
		writeConfig({ maxEditLines: 5 });
		await expect(
			handler()(toolCall("edit", { path: "a.ts", edits: [{ newText: lines(2) }] })),
		).resolves.toBeUndefined();
	});

	it("ignores other tools", async () => {
		await expect(handler()(toolCall("bash", { command: "ls" }))).resolves.toBeUndefined();
	});
});
