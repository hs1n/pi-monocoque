import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import { configPath } from "@hs1n/rpiv-config";
import { createMockCtx, createMockPi } from "@hs1n/rpiv-test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./runner.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./runner.js")>();
	return { ...actual, runRole: vi.fn() };
});

import register, { TOOL_NAME } from "./index.js";
import { runRole } from "./runner.js";

const parent = { provider: "p", id: "parent" } as Model<Api>;
const cheap = { provider: "p", id: "cheap" } as Model<Api>;

function writeModels(data: unknown) {
	const path = configPath("mono-pi", "models.json");
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, JSON.stringify(data));
}

function setup() {
	const { pi, captured } = createMockPi();
	register(pi);
	const tool = captured.tools.get(TOOL_NAME);
	if (!tool) throw new Error("Agent tool not registered");
	const ctx = createMockCtx({ model: parent, models: [parent, cheap] });
	const run = (params: Record<string, unknown>) =>
		tool.execute("tc", params as never, undefined, undefined, ctx) as Promise<{
			content: Array<{ text: string }>;
			details: Record<string, unknown>;
			isError?: boolean;
		}>;
	return { tool, run };
}

const ok = { text: "answer", stopReason: "stop", toolCalls: 2, tokens: { input: 1, output: 2, total: 3 }, cost: 0 };

beforeEach(() => {
	vi.mocked(runRole).mockReset();
	writeModels({});
});

describe("Agent tool", () => {
	it("registers as a parallel tool whose schema allows only the four roles", () => {
		const { tool } = setup();
		expect(tool.executionMode).toBe("parallel");
		const roleSchema = (tool.parameters as { properties: { subagent_type: { anyOf: Array<{ const: string }> } } })
			.properties.subagent_type;
		expect(roleSchema.anyOf.map((s) => s.const)).toEqual(["plan", "do", "check", "act"]);
	});

	it("runs the role on the parent's model and returns the child's text", async () => {
		vi.mocked(runRole).mockResolvedValue(ok);
		const result = await setup().run({ subagent_type: "plan", description: "find x", prompt: "find x" });
		expect(result.content[0].text).toBe("answer");
		expect(result.isError).toBeUndefined();
		expect(result.details).toMatchObject({ role: "plan", model: "p/parent", toolCalls: 2 });
		expect(vi.mocked(runRole).mock.calls[0][0]).toMatchObject({
			prompt: "find x",
			model: parent,
			thinking: "medium",
		});
	});

	it("uses agents.<role> from models.json over the parent's model", async () => {
		writeModels({ agents: { check: { model: "p/cheap", thinking: "high" } } });
		vi.mocked(runRole).mockResolvedValue(ok);
		await setup().run({ subagent_type: "check", description: "d", prompt: "p" });
		expect(vi.mocked(runRole).mock.calls[0][0]).toMatchObject({ model: cheap, thinking: "high" });
	});

	it("fails without running when models.json names an unknown model", async () => {
		writeModels({ agents: { do: "p/missing" } });
		const result = await setup().run({ subagent_type: "do", description: "d", prompt: "p" });
		expect(result.isError).toBe(true);
		expect(result.content[0].text).toContain('model "p/missing"');
		expect(runRole).not.toHaveBeenCalled();
	});

	it("turns an aborted or failed child into an error result", async () => {
		vi.mocked(runRole).mockResolvedValueOnce({ ...ok, stopReason: "aborted" });
		vi.mocked(runRole).mockResolvedValueOnce({ ...ok, stopReason: "error", errorMessage: "boom" });
		vi.mocked(runRole).mockRejectedValueOnce(new Error("spawn failed"));
		const { run } = setup();
		const params = { subagent_type: "act", description: "d", prompt: "p" };
		expect((await run(params)).content[0].text).toBe("act subagent was aborted.");
		expect((await run(params)).content[0].text).toBe("act subagent failed: boom");
		const thrown = await run(params);
		expect(thrown.isError).toBe(true);
		expect(thrown.content[0].text).toBe("act subagent failed: spawn failed");
	});
});
