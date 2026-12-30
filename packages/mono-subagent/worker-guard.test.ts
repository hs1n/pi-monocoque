import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { BeforeAgentStartEvent, ExtensionAPI, ToolCallEvent } from "@earendil-works/pi-coding-agent";
import { configPath } from "@hs1n/rpiv-config";
import { createMockPi } from "@hs1n/rpiv-test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { workerGuard } from "./worker-guard.js";

type ToolHandler = (event: ToolCallEvent) => Promise<{ block?: boolean; reason?: string } | undefined>;
type BeforeHandler = (event: BeforeAgentStartEvent) => Promise<void>;

const CONFIG = configPath("mono-edit-guard", "config.json");

function writeEditGuardConfig(data: unknown): void {
	mkdirSync(dirname(CONFIG), { recursive: true });
	writeFileSync(CONFIG, JSON.stringify(data));
}

function toolCall(toolName: string, input: Record<string, unknown>): ToolCallEvent {
	return { toolName, toolCallId: "call-1", input } as unknown as ToolCallEvent;
}

let root: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "worker-guard-"));
	mkdirSync(join(root, ".git"), { recursive: true });
	writeEditGuardConfig({});
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

function hooks() {
	const { pi, captured } = createMockPi();
	const extension = workerGuard(root);
	if (typeof extension === "function") throw new Error("expected an inline extension object");
	extension.factory(pi as unknown as ExtensionAPI);
	const toolHandlers = captured.events.get("tool_call") ?? [];
	const beforeHandlers = captured.events.get("before_agent_start") ?? [];
	expect(toolHandlers).toHaveLength(1);
	expect(beforeHandlers).toHaveLength(1);
	return {
		tool: toolHandlers[0] as unknown as ToolHandler,
		before: beforeHandlers[0] as unknown as BeforeHandler,
	};
}

describe("worker guard — shared edit checks", () => {
	it("blocks an oversized edit using the configured mono-edit-guard limit", async () => {
		writeEditGuardConfig({ maxEditLines: 3 });
		const newText = Array.from({ length: 4 }, (_, i) => `line ${i}`).join("\n");
		const result = await hooks().tool(toolCall("edit", { path: "file.ts", edits: [{ newText }] }));
		expect(result?.block).toBe(true);
		expect(result?.reason).toContain("edit guard blocked");
		expect(result?.reason).toContain("4 lines");
	});

	it("blocks a write with a repeated line run", async () => {
		writeEditGuardConfig({ maxRepeatedLines: 3 });
		const result = await hooks().tool(toolCall("write", { path: "file.ts", content: "same\nsame\nsame" }));
		expect(result?.block).toBe(true);
		expect(result?.reason).toContain("repeats 3 times");
	});

	it("allows an edit within the limits", async () => {
		const result = await hooks().tool(toolCall("edit", { path: "file.ts", edits: [{ newText: "ok" }] }));
		expect(result).toBeUndefined();
	});

	it("still blocks a path outside the project with the worker wording", async () => {
		const result = await hooks().tool(toolCall("edit", { path: "../outside.ts", newText: "ok" }));
		expect(result?.block).toBe(true);
		expect(result?.reason).toContain("worker guard blocked");
	});

	it("ignores tools the guard does not cover", async () => {
		const result = await hooks().tool(toolCall("read", { path: "file.ts" }));
		expect(result).toBeUndefined();
	});

	it("adds the current edit-limit guideline to the child system prompt", async () => {
		writeEditGuardConfig({ maxEditLines: 4, maxWriteLines: 6, maxRepeatedLines: 2 });
		const event = { systemPromptOptions: { promptGuidelines: [] } } as unknown as BeforeAgentStartEvent;
		await hooks().before(event);
		const guidelines = event.systemPromptOptions.promptGuidelines;
		expect(guidelines).toHaveLength(1);
		expect(guidelines[0]).toContain("at most 4 lines");
		expect(guidelines[0]).toContain("at most 6 lines");
	});
});

describe("worker guard — push rules", () => {
	it("blocks a push of any branch, and a bash guard config that does not parse cannot allow it", async () => {
		const guardConfig = configPath("mono-bash-guard", "config.json");
		mkdirSync(dirname(guardConfig), { recursive: true });
		writeFileSync(guardConfig, '{ "allowBranchPush": true, }');
		try {
			const result = await hooks().tool(toolCall("bash", { command: "git push -u origin feat/x" }));
			expect(result).toMatchObject({ block: true });
			expect(result?.reason).toContain("git push");
		} finally {
			rmSync(guardConfig, { force: true });
		}
	});
});
