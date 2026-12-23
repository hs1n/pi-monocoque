import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { configPath } from "@hs1n/rpiv-config";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_MAX_CONCURRENCY, loadSubagentConfig, parseSubagentConfig, profileSelection } from "./config.js";

describe("parseSubagentConfig: worker safety", () => {
	it("turns the worker guard on and asks before a worker by default", () => {
		expect(parseSubagentConfig({})).toMatchObject({ workerGuard: true, confirmWorker: "ask" });
	});

	it("reads workerGuard: false and each confirmWorker mode", () => {
		expect(parseSubagentConfig({ workerGuard: false }).workerGuard).toBe(false);
		expect(parseSubagentConfig({ workerGuard: "no" }).workerGuard).toBe(true);
		for (const mode of ["ask", "allow", "deny"]) {
			expect(parseSubagentConfig({ confirmWorker: mode }).confirmWorker).toBe(mode);
		}
	});

	it("treats an unknown confirmWorker value as ask", () => {
		expect(parseSubagentConfig({ confirmWorker: "yes" }).confirmWorker).toBe("ask");
		expect(parseSubagentConfig({ confirmWorker: true }).confirmWorker).toBe("ask");
	});

	it("parses valid guidance overrides and drops invalid fields", () => {
		const config = parseSubagentConfig({
			guidance: { description: "Custom", promptSnippet: "Snippet", promptGuidelines: ["Rule"] },
		});
		expect(config.guidance).toEqual({
			description: "Custom",
			promptSnippet: "Snippet",
			promptGuidelines: ["Rule"],
		});
		expect(parseSubagentConfig({ guidance: { promptSnippet: 123 } }).guidance).toEqual({});
	});
});

describe("loadSubagentConfig", () => {
	it("falls back to the defaults and warns on a malformed models.json", () => {
		const path = configPath("mono-pi", "models.json");
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, "{ not json");
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		expect(loadSubagentConfig()).toMatchObject({ maxConcurrency: 6, confirmWorker: "ask", workerGuard: true });
		expect(warn).toHaveBeenCalled();
		warn.mockRestore();
	});
});

describe("parseSubagentConfig", () => {
	it("reads profile keys as profiles and ignores every other agents key", () => {
		const config = parseSubagentConfig({
			agents: {
				scout: "a/cheap",
				reviewer: "a/review",
				worker: { model: "a/strong", thinking: "high" },
				"codebase-locator": { thinking: "low" },
			},
		});
		expect(config.profiles).toEqual({
			scout: { model: "a/cheap" },
			reviewer: { model: "a/review" },
			worker: { model: "a/strong", thinking: "high" },
		});
	});

	it("does not read the plan / do / check / act keys as profiles", () => {
		const config = parseSubagentConfig({
			agents: { plan: "a/x", do: "a/x", check: "a/x", act: "a/x" },
		});
		expect(config.profiles).toEqual({});
	});

	it("drops an unknown thinking level and an empty entry", () => {
		const config = parseSubagentConfig({ agents: { scout: { thinking: "ultra" }, worker: "" } });
		expect(config.profiles).toEqual({});
		expect(parseSubagentConfig({ agents: { scout: {} } }).profiles).toEqual({});
	});

	it("falls back to the default concurrency on a missing or invalid value", () => {
		expect(parseSubagentConfig({}).maxConcurrency).toBe(DEFAULT_MAX_CONCURRENCY);
		expect(parseSubagentConfig({ maxConcurrency: 0 }).maxConcurrency).toBe(DEFAULT_MAX_CONCURRENCY);
		expect(parseSubagentConfig({ maxConcurrency: 2.5 }).maxConcurrency).toBe(DEFAULT_MAX_CONCURRENCY);
		expect(parseSubagentConfig({ maxConcurrency: 3 }).maxConcurrency).toBe(3);
	});

	it("treats a non-object as empty", () => {
		expect(parseSubagentConfig("nope")).toEqual({
			profiles: {},
			defaults: undefined,
			maxConcurrency: 6,
			subagentTranscripts: true,
			workerGuard: true,
			confirmWorker: "ask",
			guidance: {},
		});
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
		expect(profileSelection(config, "reviewer")).toEqual({ model: "a/base", thinking: "low" });
	});

	it("is empty with no config, so the parent's model applies", () => {
		expect(profileSelection(parseSubagentConfig({}), "worker")).toEqual({});
	});

	it("ignores an agents entry that is not a profile", () => {
		const config = parseSubagentConfig({ defaults: { model: "a/base" }, agents: { "codebase-locator": "a/other" } });
		expect(profileSelection(config, "scout")).toEqual({ model: "a/base" });
	});
});
