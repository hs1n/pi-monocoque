import { readFileSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { describe, expect, it } from "vitest";
import type { AgentToolDetails } from "./details.js";
import { limitAgentOutput } from "./output-limit.js";

function details(): AgentToolDetails {
	return {
		profile: "scout",
		description: "check output limit",
		phase: "done",
		toolCalls: 0,
		recentTools: [],
		tokens: { input: 0, output: 0, total: 0 },
		cost: 0,
		durationMs: 0,
	};
}

describe("limitAgentOutput", () => {
	it("returns a short text untouched and adds no details fields", async () => {
		const d = details();
		const out = await limitAgentOutput("short answer", d);
		expect(out).toBe("short answer");
		expect(d.truncation).toBeUndefined();
		expect(d.fullOutputPath).toBeUndefined();
	});

	it("truncates a long text, spills the full text and records the path", async () => {
		const d = details();
		const full = Array.from({ length: 3000 }, (_, i) => `line ${i + 1}`).join("\n");
		const out = await limitAgentOutput(full, d);
		expect(out).toContain("[Output truncated:");
		expect(out).toContain("Full output saved to:");
		expect(d.truncation?.truncated).toBe(true);
		expect(d.truncation?.totalLines).toBe(3000);
		expect(d.fullOutputPath).toBeDefined();
		expect(readFileSync(d.fullOutputPath!, "utf-8")).toBe(full);
		rmSync(dirname(d.fullOutputPath!), { recursive: true, force: true });
	});
});
