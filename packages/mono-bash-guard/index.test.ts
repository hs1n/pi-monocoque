import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { BeforeAgentStartEvent, ExtensionContext, ToolCallEvent } from "@earendil-works/pi-coding-agent";
import { configPath } from "@hs1n/rpiv-config";
import { createMockPi } from "@hs1n/rpiv-test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadBashGuardConfig } from "./config.js";
import register, { GUARD_GUIDELINE } from "./index.js";

type Handler = (
	event: ToolCallEvent,
	ctx: ExtensionContext,
) => Promise<{ block?: boolean; reason?: string } | undefined>;
type BeforeHandler = (event: BeforeAgentStartEvent) => Promise<void>;

const CONFIG = configPath("mono-bash-guard", "config.json");

function writeConfig(data: unknown): void {
	mkdirSync(dirname(CONFIG), { recursive: true });
	writeFileSync(CONFIG, JSON.stringify(data));
}

let base: string;
let root: string;

beforeEach(() => {
	base = realpathSync(mkdtempSync(join(tmpdir(), "bash-guard-")));
	root = join(base, "project");
	mkdirSync(join(root, ".git"), { recursive: true });
	mkdirSync(join(root, "src"), { recursive: true });
	writeConfig({});
});

afterEach(() => {
	rmSync(base, { recursive: true, force: true });
});

const ctx = (cwd = root) => ({ cwd }) as unknown as ExtensionContext;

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
		before: beforeHandlers[0] as unknown as BeforeHandler,
		toolCall: toolCallHandlers[0] as unknown as Handler,
	};
}

function handler(): Handler {
	return registerHooks().toolCall;
}

function beforeEvent(guidelines: string[] = []): BeforeAgentStartEvent {
	return { systemPromptOptions: { promptGuidelines: guidelines } } as unknown as BeforeAgentStartEvent;
}

describe("loadBashGuardConfig", () => {
	it("returns the defaults without a config file", () => {
		rmSync(CONFIG);
		expect(loadBashGuardConfig()).toEqual({ enabled: true });
	});

	it("reads a boolean enabled, and falls back for another value", () => {
		writeConfig({ enabled: false });
		expect(loadBashGuardConfig()).toEqual({ enabled: false });
		writeConfig({ enabled: "false" });
		expect(loadBashGuardConfig()).toEqual({ enabled: true });
	});
});

describe("before_agent_start hook", () => {
	it("adds the rules guideline and does not duplicate it", async () => {
		const event = beforeEvent(["Existing rule."]);
		const { before } = registerHooks();
		await before(event);
		await before(event);
		expect(event.systemPromptOptions.promptGuidelines).toEqual(["Existing rule.", GUARD_GUIDELINE]);
	});

	it("adds no guideline when the guard is disabled", async () => {
		writeConfig({ enabled: false });
		const event = beforeEvent();
		await registerHooks().before(event);
		expect(event.systemPromptOptions.promptGuidelines).toEqual([]);
	});
});

describe("tool_call hook", () => {
	it("blocks git push and names the config switch", async () => {
		const result = await handler()(toolCall("bash", { command: "git push origin main" }), ctx());
		expect(result).toMatchObject({ block: true });
		expect(result?.reason).toContain("The bash guard blocked this call");
		expect(result?.reason).toContain("git push");
		expect(result?.reason).toContain("enabled");
	});

	it("blocks a command the guard cannot parse (fail closed)", async () => {
		const result = await handler()(toolCall("bash", { command: "echo 'unclosed" }), ctx());
		expect(result).toMatchObject({ block: true });
		expect(result?.reason).toContain("cannot parse");
	});

	it("blocks rm outside the project root", async () => {
		const result = await handler()(toolCall("bash", { command: "rm -rf /etc/hosts" }), ctx());
		expect(result).toMatchObject({ block: true });
	});

	it("allows a safe command", async () => {
		await expect(handler()(toolCall("bash", { command: "git status && npm test" }), ctx())).resolves.toBeUndefined();
	});

	it("blocks an edit or write path outside the project root", async () => {
		const outside = join(base, "outside.ts");
		await expect(handler()(toolCall("edit", { path: outside, edits: [] }), ctx())).resolves.toMatchObject({
			block: true,
		});
		await expect(handler()(toolCall("write", { path: "../outside.ts", content: "x" }), ctx())).resolves.toMatchObject(
			{
				block: true,
			},
		);
	});

	it("blocks a write into .git/", async () => {
		await expect(handler()(toolCall("write", { path: ".git/config", content: "x" }), ctx())).resolves.toMatchObject({
			block: true,
		});
	});

	it("allows an edit or write inside the project root", async () => {
		await expect(handler()(toolCall("edit", { path: "src/a.ts", edits: [] }), ctx())).resolves.toBeUndefined();
		await expect(handler()(toolCall("write", { path: "src/b.ts", content: "x" }), ctx())).resolves.toBeUndefined();
	});

	it("ignores other tools", async () => {
		await expect(handler()(toolCall("read", { path: "/etc/hosts" }), ctx())).resolves.toBeUndefined();
	});

	it("allows everything when the guard is disabled", async () => {
		writeConfig({ enabled: false });
		await expect(handler()(toolCall("bash", { command: "git push" }), ctx())).resolves.toBeUndefined();
		await expect(handler()(toolCall("write", { path: "/tmp/x", content: "x" }), ctx())).resolves.toBeUndefined();
	});
});
