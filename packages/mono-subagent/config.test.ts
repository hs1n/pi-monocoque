import { describe, expect, it } from "vitest";
import { DEFAULT_MAX_CONCURRENCY, parseSubagentConfig, profileSelection } from "./config.js";

describe("parseSubagentConfig", () => {
	it("reads string and object leaves for the two profiles only", () => {
		const config = parseSubagentConfig({
			agents: {
				scout: "a/cheap",
				worker: { model: "a/strong", thinking: "high" },
				"codebase-locator": "a/legacy",
			},
		});
		expect(config.profiles).toEqual({ scout: { model: "a/cheap" }, worker: { model: "a/strong", thinking: "high" } });
	});

	it("ignores the unreleased plan / do / check / act keys", () => {
		const config = parseSubagentConfig({
			agents: { plan: "a/x", do: "a/x", check: "a/x", act: "a/x" },
		});
		expect(config.profiles).toEqual({});
	});

	it("drops an unknown thinking level and an empty entry", () => {
		const config = parseSubagentConfig({ agents: { scout: { thinking: "ultra" }, worker: "" } });
		expect(config.profiles).toEqual({});
	});

	it("falls back to the default concurrency on a missing or invalid value", () => {
		expect(parseSubagentConfig({}).maxConcurrency).toBe(DEFAULT_MAX_CONCURRENCY);
		expect(parseSubagentConfig({ maxConcurrency: 0 }).maxConcurrency).toBe(DEFAULT_MAX_CONCURRENCY);
		expect(parseSubagentConfig({ maxConcurrency: 2.5 }).maxConcurrency).toBe(DEFAULT_MAX_CONCURRENCY);
		expect(parseSubagentConfig({ maxConcurrency: 3 }).maxConcurrency).toBe(3);
	});

	it("treats a non-object as empty", () => {
		expect(parseSubagentConfig("nope")).toEqual({ profiles: {}, defaults: undefined, maxConcurrency: 6 });
	});
});

describe("profileSelection", () => {
	it("merges the profile entry over defaults field by field", () => {
		const config = parseSubagentConfig({
			defaults: { model: "a/base", thinking: "low" },
			agents: { worker: { thinking: "high" } },
		});
		expect(profileSelection(config, "worker")).toEqual({ model: "a/base", thinking: "high" });
		expect(profileSelection(config, "scout")).toEqual({ model: "a/base", thinking: "low" });
	});

	it("is empty with no config, so the parent's model applies", () => {
		expect(profileSelection(parseSubagentConfig({}), "worker")).toEqual({});
	});
});
