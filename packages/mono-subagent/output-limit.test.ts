import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import type { AgentToolDetails } from "./details.js";
import { limitAgentOutput, pruneSpillDirs, SPILL_RETENTION_MS } from "./output-limit.js";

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

describe("limitAgentOutput: one very long line", () => {
	it("shows the start of the line instead of nothing", async () => {
		const d = details();
		const out = await limitAgentOutput("é".repeat(40_000), d);
		expect(out.startsWith("é".repeat(100))).toBe(true);
		expect(out).not.toContain("\uFFFD");
		expect(out).toContain("head -c");
		rmSync(dirname(d.fullOutputPath!), { recursive: true, force: true });
	});
});

describe("pruneSpillDirs", () => {
	it("removes only old mono-subagent spill directories", async () => {
		const base = mkdtempSync(join(tmpdir(), "mono-subagent-prune-"));
		const oldDir = join(base, "mono-subagent-old");
		const freshDir = join(base, "mono-subagent-fresh");
		const otherDir = join(base, "other-tool-old");
		for (const dir of [oldDir, freshDir, otherDir]) mkdirSync(dir);
		const old = new Date(Date.now() - SPILL_RETENTION_MS - 1000);
		utimesSync(oldDir, old, old);
		utimesSync(otherDir, old, old);

		expect(await pruneSpillDirs(Date.now(), base)).toBe(1);
		expect(existsSync(oldDir)).toBe(false);
		expect(existsSync(freshDir)).toBe(true);
		expect(existsSync(otherDir)).toBe(true);
		rmSync(base, { recursive: true, force: true });
	});
});
