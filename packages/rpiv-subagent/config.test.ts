import { describe, expect, it } from "vitest";
import { DEFAULT_MAX_CONCURRENCY, parseSubagentConfig, roleSelection } from "./config.js";

describe("parseSubagentConfig", () => {
	it("reads string and object leaves for the four roles only", () => {
		const config = parseSubagentConfig({
			agents: {
				plan: "a/cheap",
				check: { model: "a/strong", thinking: "high" },
				"codebase-locator": "a/legacy",
			},
		});
		expect(config.roles).toEqual({ plan: { model: "a/cheap" }, check: { model: "a/strong", thinking: "high" } });
	});

	it("drops an unknown thinking level and an empty entry", () => {
		const config = parseSubagentConfig({ agents: { do: { thinking: "ultra" }, act: "" } });
		expect(config.roles).toEqual({});
	});

	it("falls back to the default concurrency on a missing or invalid value", () => {
		expect(parseSubagentConfig({}).maxConcurrency).toBe(DEFAULT_MAX_CONCURRENCY);
		expect(parseSubagentConfig({ maxConcurrency: 0 }).maxConcurrency).toBe(DEFAULT_MAX_CONCURRENCY);
		expect(parseSubagentConfig({ maxConcurrency: 2.5 }).maxConcurrency).toBe(DEFAULT_MAX_CONCURRENCY);
		expect(parseSubagentConfig({ maxConcurrency: 3 }).maxConcurrency).toBe(3);
	});

	it("treats a non-object as empty", () => {
		expect(parseSubagentConfig("nope")).toEqual({ roles: {}, defaults: undefined, maxConcurrency: 6 });
	});
});

describe("roleSelection", () => {
	it("merges the role entry over defaults field by field", () => {
		const config = parseSubagentConfig({
			defaults: { model: "a/base", thinking: "low" },
			agents: { check: { thinking: "high" } },
		});
		expect(roleSelection(config, "check")).toEqual({ model: "a/base", thinking: "high" });
		expect(roleSelection(config, "plan")).toEqual({ model: "a/base", thinking: "low" });
	});

	it("is empty with no config, so the parent's model applies", () => {
		expect(roleSelection(parseSubagentConfig({}), "do")).toEqual({});
	});
});
