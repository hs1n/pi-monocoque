import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_AUTONAME_ENABLED, loadAutonameConfig } from "./config.js";

const CONFIG_PATH = join(process.env.HOME!, ".config", "mono-autoname", "config.json");

function writeConfig(contents: string): void {
	mkdirSync(dirname(CONFIG_PATH), { recursive: true });
	writeFileSync(CONFIG_PATH, contents, "utf-8");
}

afterEach(() => {
	rmSync(CONFIG_PATH, { force: true });
});

describe("loadAutonameConfig", () => {
	it("defaults to enabled when the file is missing or invalid", () => {
		expect(loadAutonameConfig()).toEqual({ enabled: DEFAULT_AUTONAME_ENABLED });
		writeConfig("{not json");
		expect(loadAutonameConfig()).toEqual({ enabled: true });
		writeConfig(JSON.stringify({ enabled: "false" }));
		expect(loadAutonameConfig()).toEqual({ enabled: true });
		writeConfig(JSON.stringify([]));
		expect(loadAutonameConfig()).toEqual({ enabled: true });
	});

	it("reads an explicit enabled flag", () => {
		writeConfig(JSON.stringify({ enabled: false }));
		expect(loadAutonameConfig()).toEqual({ enabled: false });
		writeConfig(JSON.stringify({ enabled: true }));
		expect(loadAutonameConfig()).toEqual({ enabled: true });
	});
});
