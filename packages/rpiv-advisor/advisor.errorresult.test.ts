import type { Theme } from "@earendil-works/pi-coding-agent";
import { createMockCtx, createMockPi, makeTheme } from "@hs1n/rpiv-test-utils";
import { Value } from "typebox/value";
import { describe, expect, it, vi } from "vitest";

vi.mock("@earendil-works/pi-ai", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@earendil-works/pi-ai")>();
	return {
		...actual,
		getSupportedThinkingLevels: vi.fn(() => ["off", "minimal", "low", "medium", "high"]),
	};
});

import { registerAdvisorTool, setAdvisorEffort, setAdvisorModel } from "./advisor/index.js";

describe("advisor execute — buildErrorResult envelope", () => {
	it("omits advisorModel when label undefined (no model selected)", async () => {
		setAdvisorModel(undefined);
		const { pi, captured } = createMockPi();
		registerAdvisorTool(pi);
		const tool = captured.tools.get("advisor");
		expect(tool).toBeDefined();
		const ctx = createMockCtx();
		const result = await tool?.execute?.("tc1", {}, undefined as never, undefined as never, ctx);
		expect(result?.content[0]).toMatchObject({ type: "text", text: expect.stringMatching(/^Error: /) });
		expect(result?.details).toMatchObject({ error: "no advisor model selected" });
		expect(result?.details).not.toHaveProperty("advisorModel");
		expect(result?.isError).toBe(true);
		const schema = tool?.outputSchema;
		expect(schema).toBeDefined();
		expect(Value.Check(schema!, result?.structuredContent)).toBe(true);
		expect(result?.structuredContent).toMatchObject({ error: "no advisor model selected" });
	});

	it("reflects current effort in details.effort", async () => {
		setAdvisorModel(undefined);
		setAdvisorEffort("medium");
		const { pi, captured } = createMockPi();
		registerAdvisorTool(pi);
		const tool = captured.tools.get("advisor");
		const ctx = createMockCtx();
		const result = await tool?.execute?.("tc1", {}, undefined as never, undefined as never, ctx);
		expect(result?.details).toMatchObject({ effort: "medium" });
	});

	it("includes advisorModel label when model is set but auth fails", async () => {
		setAdvisorModel({ provider: "a", id: "m" } as never);
		const { pi, captured } = createMockPi();
		registerAdvisorTool(pi);
		const tool = captured.tools.get("advisor");
		const ctx = createMockCtx();
		ctx.modelRegistry = {
			...ctx.modelRegistry,
			getApiKeyAndHeaders: (async () => ({ ok: false, error: "bad" })) as never,
		} as never;
		const result = await tool?.execute?.("tc1", {}, undefined as never, undefined as never, ctx);
		expect(result?.details).toMatchObject({ advisorModel: "a:m", error: "bad" });
		expect(result?.isError).toBe(true);
	});
});

describe("advisor tool renderers", () => {
	const theme = makeTheme() as unknown as Theme;

	it("marks the tool read-only and open-world", () => {
		const { pi, captured } = createMockPi();
		registerAdvisorTool(pi);
		expect(captured.tools.get("advisor")?.annotations).toEqual({ readOnlyHint: true, openWorldHint: true });
	});

	it("renderCall shows the Advisor label", () => {
		const { pi, captured } = createMockPi();
		registerAdvisorTool(pi);
		const node = captured.tools.get("advisor")!.renderCall?.({} as never, theme, undefined as never) as unknown as {
			text: string;
		};
		expect(node.text).toContain("Advisor");
	});

	it("renderResult shows the error text on an error result", () => {
		const { pi, captured } = createMockPi();
		registerAdvisorTool(pi);
		const node = captured.tools.get("advisor")!.renderResult?.(
			{
				content: [{ type: "text", text: "Error: Advisor call failed: 502" }],
				details: { error: "502" },
				isError: true,
			} as never,
			{} as never,
			theme,
			{ isError: true } as never,
		);
		expect((node as unknown as { text: string }).text).toContain("✗");
		expect((node as unknown as { text: string }).text).toContain("Advisor call failed: 502");
	});
});
