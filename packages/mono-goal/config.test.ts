import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_COMMAND_TIMEOUT_SEC, DEFAULT_MAX_TURNS, loadGoalConfig, loadGuardOptions } from "./config.js";

const CONFIG_PATH = join(process.env.HOME!, ".config", "mono-goal", "config.json");
const GUARD_CONFIG_PATH = join(process.env.HOME!, ".config", "mono-bash-guard", "config.json");

function writeConfig(contents: string): void {
	mkdirSync(dirname(CONFIG_PATH), { recursive: true });
	writeFileSync(CONFIG_PATH, contents, "utf-8");
}

afterEach(() => {
	rmSync(CONFIG_PATH, { force: true });
	rmSync(GUARD_CONFIG_PATH, { force: true });
});

describe("loadGoalConfig", () => {
	it("defaults to 3 when the file is missing or invalid", () => {
		expect(loadGoalConfig()).toEqual({ commandTimeoutSec: 120, maxTurns: DEFAULT_MAX_TURNS });
		writeConfig("{not json");
		expect(loadGoalConfig()).toEqual({ commandTimeoutSec: 120, maxTurns: 3 });
		writeConfig(JSON.stringify({ maxTurns: 0 }));
		expect(loadGoalConfig()).toEqual({ commandTimeoutSec: 120, maxTurns: 3 });
		writeConfig(JSON.stringify({ maxTurns: "5" }));
		expect(loadGoalConfig()).toEqual({ commandTimeoutSec: 120, maxTurns: 3 });
		writeConfig(JSON.stringify({ maxTurns: 1.5 }));
		expect(loadGoalConfig()).toEqual({ commandTimeoutSec: 120, maxTurns: 3 });
	});

	it("reads a positive integer maxTurns", () => {
		writeConfig(JSON.stringify({ maxTurns: 7 }));
		expect(loadGoalConfig()).toEqual({ commandTimeoutSec: 120, maxTurns: 7 });
	});

	it("reads a non-empty judgeModel string and drops any other value", () => {
		writeConfig(JSON.stringify({ judgeModel: " openai/gpt-x " }));
		expect(loadGoalConfig()).toEqual({ commandTimeoutSec: 120, maxTurns: 3, judgeModel: "openai/gpt-x" });
		writeConfig(JSON.stringify({ maxTurns: 2, judgeModel: "" }));
		expect(loadGoalConfig()).toEqual({ commandTimeoutSec: 120, maxTurns: 2 });
		writeConfig(JSON.stringify({ judgeModel: 5 }));
		expect(loadGoalConfig()).toEqual({ commandTimeoutSec: 120, maxTurns: 3 });
	});

	it("reads a positive commandTimeoutSec and falls back to 120 for another value", () => {
		writeConfig(JSON.stringify({ commandTimeoutSec: 30 }));
		expect(loadGoalConfig().commandTimeoutSec).toBe(30);
		for (const bad of [0, -1, "30", null, 1e12]) {
			writeConfig(JSON.stringify({ commandTimeoutSec: bad }));
			expect(loadGoalConfig().commandTimeoutSec).toBe(DEFAULT_COMMAND_TIMEOUT_SEC);
		}
	});
});

describe("loadGuardOptions", () => {
	it("reads the push rules of the bash guard config, also when that guard is off", () => {
		expect(loadGuardOptions()).toEqual({ allowBranchPush: true, protectedBranches: ["main", "master"] });
		mkdirSync(dirname(GUARD_CONFIG_PATH), { recursive: true });
		writeFileSync(
			GUARD_CONFIG_PATH,
			JSON.stringify({ enabled: false, allowBranchPush: false, protectedBranches: ["dev"] }),
			"utf-8",
		);
		expect(loadGuardOptions()).toEqual({ allowBranchPush: false, protectedBranches: ["dev"] });
	});
});
