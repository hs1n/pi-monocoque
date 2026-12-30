import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_MAX_TURNS, loadGoalConfig } from "./config.js";

const CONFIG_PATH = join(process.env.HOME!, ".config", "mono-goal", "config.json");

function writeConfig(contents: string): void {
	mkdirSync(dirname(CONFIG_PATH), { recursive: true });
	writeFileSync(CONFIG_PATH, contents, "utf-8");
}

afterEach(() => {
	rmSync(CONFIG_PATH, { force: true });
});

describe("loadGoalConfig", () => {
	it("defaults to 3 when the file is missing or invalid", () => {
		expect(loadGoalConfig()).toEqual({ maxTurns: DEFAULT_MAX_TURNS });
		writeConfig("{not json");
		expect(loadGoalConfig()).toEqual({ maxTurns: 3 });
		writeConfig(JSON.stringify({ maxTurns: 0 }));
		expect(loadGoalConfig()).toEqual({ maxTurns: 3 });
		writeConfig(JSON.stringify({ maxTurns: "5" }));
		expect(loadGoalConfig()).toEqual({ maxTurns: 3 });
		writeConfig(JSON.stringify({ maxTurns: 1.5 }));
		expect(loadGoalConfig()).toEqual({ maxTurns: 3 });
	});

	it("reads a positive integer maxTurns", () => {
		writeConfig(JSON.stringify({ maxTurns: 7 }));
		expect(loadGoalConfig()).toEqual({ maxTurns: 7 });
	});

	it("reads a non-empty judgeModel string and drops any other value", () => {
		writeConfig(JSON.stringify({ judgeModel: " openai/gpt-x " }));
		expect(loadGoalConfig()).toEqual({ maxTurns: 3, judgeModel: "openai/gpt-x" });
		writeConfig(JSON.stringify({ maxTurns: 2, judgeModel: "" }));
		expect(loadGoalConfig()).toEqual({ maxTurns: 2 });
		writeConfig(JSON.stringify({ judgeModel: 5 }));
		expect(loadGoalConfig()).toEqual({ maxTurns: 3 });
	});
});
