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

	function renderResult(
		result: {
			content?: Array<{ type: string; text?: string }>;
			details?: { advisorModel?: string };
			isError?: boolean;
		},
		options: { expanded?: boolean; isPartial?: boolean } = {},
		context?: { isError?: boolean },
	): string {
		const { pi, captured } = createMockPi();
		registerAdvisorTool(pi);
		const node = captured.tools
			.get("advisor")!
			.renderResult?.(
				{ content: [], ...result } as never,
				{ expanded: false, isPartial: false, ...options } as never,
				theme,
				context as never,
			);
		return (node as unknown as { text: string }).text;
	}

	it("renderResult shows the partial state while waiting", () => {
		expect(renderResult({}, { isPartial: true })).toContain("Consulting advisor...");
	});

	it("renderResult shows the model on success, and just the check when none is known", () => {
		const withModel = renderResult({
			content: [{ type: "text", text: "Advice" }],
			details: { advisorModel: "anthropic:claude" },
		});
		expect(withModel).toBe("✓: anthropic:claude");
		expect(renderResult({ content: [{ type: "text", text: "Advice" }] })).toBe("✓");
	});

	it("renderResult previews at most 15 lines only when expanded", () => {
		const lines = Array.from({ length: 20 }, (_, i) => `L${i + 1}`);
		const content = [{ type: "text", text: lines.join("\n") }];
		expect(renderResult({ content })).toBe("✓");
		const expanded = renderResult({ content }, { expanded: true });
		expect(expanded).toContain("\n  L1");
		expect(expanded).toContain("\n  L15");
		expect(expanded).not.toContain("\n  L16");
		expect(expanded.split("\n").slice(1)).toHaveLength(15);
	});

	it("renderResult treats context.isError as an error result", () => {
		const text = renderResult({ content: [{ type: "text", text: "Error: blocked" }] }, {}, { isError: true });
		expect(text).toContain("✗ Error: blocked");
	});

	it("renderResult falls back to the generic message when an error result has no text", () => {
		expect(renderResult({ content: [], isError: true })).toBe("✗ Advisor call failed");
	});
});
