import { describe, expect, it } from "vitest";
import { DEFAULT_MAX_CONCURRENCY, parseSubagentConfig, profileSelection } from "./config.js";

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
});

describe("parseSubagentConfig", () => {
	it("reads profile keys as profiles and every other agents key as a brief override", () => {
		const config = parseSubagentConfig({
			agents: {
				scout: "a/cheap",
				worker: { model: "a/strong", thinking: "high" },
				"codebase-locator": { thinking: "low" },
			},
		});
		expect(config.profiles).toEqual({ scout: { model: "a/cheap" }, worker: { model: "a/strong", thinking: "high" } });
		expect([...config.briefs]).toEqual([["codebase-locator", { thinking: "low" }]]);
	});

	it("does not read the plan / do / check / act keys as profiles", () => {
		const config = parseSubagentConfig({
			agents: { plan: "a/x", do: "a/x", check: "a/x", act: "a/x" },
		});
		expect(config.profiles).toEqual({});
	});

	it("drops an unknown thinking level and an empty entry", () => {
		const config = parseSubagentConfig({ agents: { scout: { thinking: "ultra" }, worker: "", fixer: {} } });
		expect(config.profiles).toEqual({});
		expect(config.briefs.size).toBe(0);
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
			briefs: new Map(),
			defaults: undefined,
			maxConcurrency: 6,
			subagentTranscripts: true,
			workerGuard: true,
			confirmWorker: "ask",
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
	});

	it("is empty with no config, so the parent's model applies", () => {
		expect(profileSelection(parseSubagentConfig({}), "worker")).toEqual({});
		expect(profileSelection(parseSubagentConfig({}), "worker", "fixer")).toEqual({});
	});

	it("puts the brief entry over the profile entry over defaults, field by field", () => {
		const config = parseSubagentConfig({
			defaults: { model: "a/base", thinking: "low" },
			agents: { scout: { model: "a/scout" }, "scope-tracer": { model: "a/brief", thinking: "max" } },
		});
		expect(profileSelection(config, "scout", "scope-tracer")).toEqual({ model: "a/brief", thinking: "max" });
	});

	it("keeps the profile's model when the brief entry sets only thinking", () => {
		const config = parseSubagentConfig({
			defaults: { thinking: "low" },
			agents: { scout: { model: "a/scout" }, "scope-tracer": { thinking: "high" } },
		});
		expect(profileSelection(config, "scout", "scope-tracer")).toEqual({ model: "a/scout", thinking: "high" });
	});

	it("falls through to defaults, then the parent, for a field that the brief and profile do not set", () => {
		const config = parseSubagentConfig({ defaults: { model: "a/base" }, agents: { "scope-tracer": "a/brief" } });
		expect(profileSelection(config, "scout", "scope-tracer")).toEqual({ model: "a/brief" });
		expect(profileSelection(config, "scout", "codebase-locator")).toEqual({ model: "a/base" });
		expect(profileSelection(config, "scout")).toEqual({ model: "a/base" });
	});

	it("does not use a brief entry for a dispatch with no brief", () => {
		const config = parseSubagentConfig({ agents: { "scope-tracer": "a/brief" } });
		expect(profileSelection(config, "scout")).toEqual({});
	});
});
