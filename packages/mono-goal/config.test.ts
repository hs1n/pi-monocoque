import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_COMMAND_TIMEOUT_SEC, DEFAULT_MAX_TURNS, loadGoalConfig, loadGuardOptions } from "./config.js";

const CONFIG_PATH = join(process.env.HOME!, ".config", "mono-goal", "config.json");
const GUARD_CONFIG_PATH = join(process.env.HOME!, ".config", "mono-bash-guard", "config.json");

function writeConfig(contents: string): void {
	mkdirSync(dirname(CONFIG_PATH), { recursive: true });
	writeFileSync(CONFIG_PATH, contents, "utf-8");
}

const LIMIT_DEFAULTS = { maxAttemptsPerCriterion: 2, maxStaleRuns: 2, stopOnRegression: true, maxCostUsd: 1 };

afterEach(() => {
	rmSync(CONFIG_PATH, { force: true });
	rmSync(GUARD_CONFIG_PATH, { force: true });
});

describe("loadGoalConfig", () => {
	it("defaults to 3 when the file is missing or invalid", () => {
		expect(loadGoalConfig()).toEqual({ ...LIMIT_DEFAULTS, commandTimeoutSec: 120, maxTurns: DEFAULT_MAX_TURNS });
		writeConfig("{not json");
		expect(loadGoalConfig()).toEqual({ ...LIMIT_DEFAULTS, commandTimeoutSec: 120, maxTurns: 3 });
		writeConfig(JSON.stringify({ maxTurns: 0 }));
		expect(loadGoalConfig()).toEqual({ ...LIMIT_DEFAULTS, commandTimeoutSec: 120, maxTurns: 3 });
		writeConfig(JSON.stringify({ maxTurns: "5" }));
		expect(loadGoalConfig()).toEqual({ ...LIMIT_DEFAULTS, commandTimeoutSec: 120, maxTurns: 3 });
		writeConfig(JSON.stringify({ maxTurns: 1.5 }));
		expect(loadGoalConfig()).toEqual({ ...LIMIT_DEFAULTS, commandTimeoutSec: 120, maxTurns: 3 });
	});

	it("reads a positive integer maxTurns", () => {
		writeConfig(JSON.stringify({ maxTurns: 7 }));
		expect(loadGoalConfig()).toEqual({ ...LIMIT_DEFAULTS, commandTimeoutSec: 120, maxTurns: 7 });
	});

	it("reads a non-empty judgeModel string and drops any other value", () => {
		writeConfig(JSON.stringify({ judgeModel: " openai/gpt-x " }));
		expect(loadGoalConfig()).toEqual({
			...LIMIT_DEFAULTS,
			commandTimeoutSec: 120,
			maxTurns: 3,
			judgeModel: "openai/gpt-x",
		});
		writeConfig(JSON.stringify({ maxTurns: 2, judgeModel: "" }));
		expect(loadGoalConfig()).toEqual({ ...LIMIT_DEFAULTS, commandTimeoutSec: 120, maxTurns: 2 });
		writeConfig(JSON.stringify({ judgeModel: 5 }));
		expect(loadGoalConfig()).toEqual({ ...LIMIT_DEFAULTS, commandTimeoutSec: 120, maxTurns: 3 });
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

describe("loadGoalConfig limits", () => {
	it("reads positive integer attempt and stale limits, else the default 2", () => {
		writeConfig(JSON.stringify({ maxAttemptsPerCriterion: 4, maxStaleRuns: 5 }));
		expect(loadGoalConfig()).toMatchObject({ maxAttemptsPerCriterion: 4, maxStaleRuns: 5 });
		for (const bad of [0, -1, 1.5, "3", null]) {
			writeConfig(JSON.stringify({ maxAttemptsPerCriterion: bad, maxStaleRuns: bad }));
			expect(loadGoalConfig()).toMatchObject({ maxAttemptsPerCriterion: 2, maxStaleRuns: 2 });
		}
	});

	it("stops on regression unless stopOnRegression is false", () => {
		writeConfig(JSON.stringify({ stopOnRegression: false }));
		expect(loadGoalConfig().stopOnRegression).toBe(false);
		writeConfig(JSON.stringify({ stopOnRegression: "no" }));
		expect(loadGoalConfig().stopOnRegression).toBe(true);
	});

	it("has a cost limit of $1 unless maxCostUsd is a positive number", () => {
		expect(loadGoalConfig().maxCostUsd).toBe(1);
		writeConfig("{not json");
		expect(loadGoalConfig().maxCostUsd).toBe(1);
		writeConfig(JSON.stringify({ maxCostUsd: 2.5 }));
		expect(loadGoalConfig().maxCostUsd).toBe(2.5);
		for (const bad of [0, -1, "2", null, Number.POSITIVE_INFINITY]) {
			writeConfig(JSON.stringify({ maxCostUsd: bad }));
			expect(loadGoalConfig().maxCostUsd).toBe(1);
		}
	});

	it("names a maxCostUsd that is set but not a number above 0", () => {
		expect(loadGoalConfig().invalidMaxCostUsd).toBeUndefined();
		writeConfig(JSON.stringify({ maxCostUsd: 2.5 }));
		expect(loadGoalConfig().invalidMaxCostUsd).toBeUndefined();
		writeConfig(JSON.stringify({ maxCostUsd: null }));
		expect(loadGoalConfig().invalidMaxCostUsd).toBeUndefined();
		for (const [bad, shown] of [
			[0, "0"],
			[-1, "-1"],
			["2", '"2"'],
		] as const) {
			writeConfig(JSON.stringify({ maxCostUsd: bad }));
			expect(loadGoalConfig().invalidMaxCostUsd).toBe(shown);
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

	it("gives the strict push rules and warns once while the bash guard config does not parse", () => {
		mkdirSync(dirname(GUARD_CONFIG_PATH), { recursive: true });
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			for (const contents of ['{ "allowBranchPush": true, "protectedBranches": ["dev"], }', '"x"']) {
				writeFileSync(GUARD_CONFIG_PATH, contents, "utf-8");
				warn.mockClear();
				expect(loadGuardOptions()).toEqual({ allowBranchPush: false, protectedBranches: ["main", "master"] });
				loadGuardOptions();
				expect(warn).toHaveBeenCalledTimes(1);
				expect(warn.mock.calls[0]?.[0]).toContain(GUARD_CONFIG_PATH);
				expect(warn.mock.calls[0]?.[0]).toContain("git push is blocked until you fix it");
			}
		} finally {
			warn.mockRestore();
		}
	});
});
