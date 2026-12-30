import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_LIMITS, loadLoopConfig } from "./config.js";

const CONFIG_PATH = join(process.env.HOME!, ".config", "mono-loop", "config.json");

function writeRaw(text: string): void {
	mkdirSync(dirname(CONFIG_PATH), { recursive: true });
	writeFileSync(CONFIG_PATH, text, "utf-8");
}

afterEach(() => {
	rmSync(dirname(CONFIG_PATH), { recursive: true, force: true });
});

describe("loadLoopConfig", () => {
	it("gives the defaults with no file", () => {
		expect(loadLoopConfig()).toEqual({
			limits: { maxTurns: 20, maxDurationHours: 8, maxCostUsd: 1, maxFailures: 2 },
		});
	});

	it("reads each limit", () => {
		writeRaw(JSON.stringify({ maxTurns: 5, maxDurationHours: 0.5, maxCostUsd: 2.5, maxFailures: 1 }));
		expect(loadLoopConfig()).toEqual({
			limits: { maxTurns: 5, maxDurationHours: 0.5, maxCostUsd: 2.5, maxFailures: 1 },
		});
	});

	it("gives the default for a bad value", () => {
		writeRaw(JSON.stringify({ maxTurns: 1.5, maxDurationHours: -1, maxCostUsd: "5", maxFailures: 0 }));
		expect(loadLoopConfig().limits).toEqual(DEFAULT_LIMITS);
	});

	it("gives the strict defaults and names the file when it does not parse", () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		for (const text of ["{ not json", "[1, 2]", "42", "null"]) {
			writeRaw(text);
			expect(loadLoopConfig()).toEqual({ limits: { ...DEFAULT_LIMITS }, malformed: CONFIG_PATH });
		}
		// The caller warns once; the loader itself does not print.
		expect(warn).not.toHaveBeenCalled();
	});
});
