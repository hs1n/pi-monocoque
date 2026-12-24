import { describe, expect, it } from "vitest";
import { createMockCtx, createMockPi } from "./pi.js";

function tool(name: string, extra: Record<string, unknown> = {}) {
	return {
		name,
		label: name,
		description: name,
		parameters: {},
		execute: async () => ({ content: [], details: undefined }),
		...extra,
	} as never;
}

describe("createMockPi — registerTool active-tool rule", () => {
	it("adds direct and model-only tools with defaultActive unset", () => {
		const { pi, captured } = createMockPi();
		pi.registerTool(tool("direct"));
		pi.registerTool(tool("model_only", { exposure: "model-only" }));
		expect(captured.activeTools).toEqual(["direct", "model_only"]);
		expect(pi.getActiveTools()).toEqual(["direct", "model_only"]);
	});

	it("does not activate deferred, codemode or hidden tools", () => {
		const { pi, captured } = createMockPi();
		for (const exposure of ["deferred", "codemode", "hidden"]) {
			pi.registerTool(tool(exposure, { exposure }));
		}
		expect(captured.activeTools).toEqual([]);
		expect(captured.tools.size).toBe(3);
	});

	it("honors defaultActive: false", () => {
		const { pi, captured } = createMockPi();
		pi.registerTool(tool("inactive", { defaultActive: false }));
		pi.registerTool(tool("active"));
		expect(captured.activeTools).toEqual(["active"]);
	});

	it("setActiveTools replaces the active list", () => {
		const { pi, captured } = createMockPi();
		pi.registerTool(tool("a"));
		pi.setActiveTools(["b"]);
		expect(captured.activeTools).toEqual(["b"]);
		expect(pi.getActiveTools()).toEqual(["b"]);
	});
});

describe("createMockCtx — remaining ExtensionContext members", () => {
	it("fills the members added to match the host context", () => {
		const ctx = createMockCtx();
		expect(ctx.signal).toBeUndefined();
		expect(ctx.thinkingLevel).toBeUndefined();
		expect(ctx.scopedModels).toEqual([]);
		expect(ctx.isProjectTrusted()).toBe(true);
		expect(ctx.hasPendingMessages()).toBe(false);
		expect(ctx.getContextUsage()).toBeUndefined();
		expect(ctx.getSystemPrompt()).toBe("");
		expect(() => ctx.abort()).not.toThrow();
		expect(() => ctx.shutdown()).not.toThrow();
		expect(() => ctx.compact()).not.toThrow();
	});
});

describe("createMockPi — appendUsage", () => {
	it("collects each usage record in the usage bucket", () => {
		const { pi, captured } = createMockPi();
		const record = {
			kind: "subagent",
			provider: "p",
			model: "m",
			usage: {
				input: 1,
				output: 2,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 3,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			note: "scout",
		};
		pi.appendUsage(record);
		expect(captured.usage).toEqual([record]);
	});
});
