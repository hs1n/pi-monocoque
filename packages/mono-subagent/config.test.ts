import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { configPath } from "@hs1n/rpiv-config";
import { describe, expect, it, vi } from "vitest";
import {
	DEFAULT_LIMITS,
	DEFAULT_MAX_CONCURRENCY,
	loadSubagentConfig,
	parseSubagentConfig,
	profileSelection,
} from "./config.js";

describe("parseSubagentConfig: worker safety", () => {
	it("turns the worker guard on and lets every profile start without asking by default", () => {
		expect(parseSubagentConfig({})).toMatchObject({
			workerGuard: true,
			confirm: { scout: "allow", reviewer: "allow", worker: "allow" },
		});
	});

	it("reads workerGuard: false and each confirm mode", () => {
		expect(parseSubagentConfig({ workerGuard: false }).workerGuard).toBe(false);
		expect(parseSubagentConfig({ workerGuard: "no" }).workerGuard).toBe(true);
		for (const mode of ["ask", "allow", "deny"]) {
			expect(parseSubagentConfig({ confirm: { worker: mode } }).confirm.worker).toBe(mode);
			expect(parseSubagentConfig({ confirm: mode }).confirm).toEqual({ scout: mode, reviewer: mode, worker: mode });
		}
	});

	it("reads confirm per profile and ignores a key that is not a profile", () => {
		const config = parseSubagentConfig({ confirm: { scout: "ask", worker: "deny", coder: "deny" } });
		expect(config.confirm).toEqual({ scout: "ask", reviewer: "allow", worker: "deny" });
	});

	it("keeps the legacy confirmWorker key as the worker fallback", () => {
		expect(parseSubagentConfig({ confirmWorker: "ask" }).confirm).toEqual({
			scout: "allow",
			reviewer: "allow",
			worker: "ask",
		});
		// A bare confirm string applies to all, but the legacy worker key still wins for worker.
		expect(parseSubagentConfig({ confirm: "deny", confirmWorker: "allow" }).confirm).toEqual({
			scout: "deny",
			reviewer: "deny",
			worker: "allow",
		});
		// confirm.worker wins over the legacy key.
		expect(parseSubagentConfig({ confirm: { worker: "allow" }, confirmWorker: "deny" }).confirm.worker).toBe("allow");
	});

	it("treats an unknown confirm value as ask, at each level of the precedence", () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			expect(parseSubagentConfig({ confirm: "yes" }).confirm).toEqual({
				scout: "ask",
				reviewer: "ask",
				worker: "ask",
			});
			expect(parseSubagentConfig({ confirm: { scout: true } }).confirm).toEqual({
				scout: "ask",
				reviewer: "allow",
				worker: "allow",
			});
			expect(parseSubagentConfig({ confirmWorker: "yes" }).confirm.worker).toBe("ask");
			expect(parseSubagentConfig({ confirmWorker: true }).confirm.worker).toBe("ask");
			// An unknown value decides for its profile: it does not fall through to a later key.
			expect(parseSubagentConfig({ confirm: { worker: "Ask" }, confirmWorker: "allow" }).confirm.worker).toBe("ask");
			expect(parseSubagentConfig({ confirm: "Allow", confirmWorker: "allow" }).confirm).toEqual({
				scout: "ask",
				reviewer: "ask",
				worker: "allow",
			});
		} finally {
			warn.mockRestore();
		}
	});

	it("warns once for each profile and unknown value, and names the accepted values", () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			parseSubagentConfig({ confirm: { reviewer: "Deny" } });
			parseSubagentConfig({ confirm: { reviewer: "Deny" } });
			expect(warn).toHaveBeenCalledTimes(1);
			const message = String(warn.mock.calls[0]?.[0]);
			expect(message).toContain("reviewer");
			expect(message).toContain('"Deny"');
			expect(message).toContain('"ask", "allow", "deny"');
			// An absent value gives "allow" and no warning.
			warn.mockClear();
			expect(parseSubagentConfig({ confirm: { scout: "ask" } }).confirm.worker).toBe("allow");
			expect(warn).not.toHaveBeenCalled();
		} finally {
			warn.mockRestore();
		}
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
	it("falls back to the defaults, but asks before every profile, on a malformed models.json", () => {
		const path = configPath("mono-pi", "models.json");
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, "{ not json");
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		expect(loadSubagentConfig()).toMatchObject({
			maxConcurrency: 6,
			confirm: { scout: "ask", reviewer: "ask", worker: "ask" },
			workerGuard: true,
			// The broken file may have held `subagentTranscripts: false`.
			subagentTranscripts: false,
		});
		expect(warn).toHaveBeenCalled();
		warn.mockRestore();
	});

	it.each(["[]", '"x"', "3", "null"])("asks before every profile, with a warning, on a models.json of %s", (text) => {
		const path = configPath("mono-pi", "models.json");
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, text);
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			expect(loadSubagentConfig().confirm).toEqual({ scout: "ask", reviewer: "ask", worker: "ask" });
			expect(loadSubagentConfig().subagentTranscripts).toBe(false);
			expect(warn).toHaveBeenCalledTimes(1);
			expect(String(warn.mock.calls[0]?.[0])).toContain(path);
			// The file is read on every dispatch: the warning comes once for each version of it.
			loadSubagentConfig();
			expect(warn).toHaveBeenCalledTimes(1);
		} finally {
			warn.mockRestore();
		}
	});

	it("allows every profile, with no warning, when there is no models.json", () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			expect(loadSubagentConfig().confirm).toEqual({ scout: "allow", reviewer: "allow", worker: "allow" });
			expect(warn).not.toHaveBeenCalled();
		} finally {
			warn.mockRestore();
		}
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

	it("treats a non-object as empty, but asks before every profile", () => {
		for (const raw of ["nope", [], 3, null]) {
			expect(parseSubagentConfig(raw)).toEqual({
				profiles: {},
				defaults: undefined,
				maxConcurrency: 6,
				subagentTranscripts: false,
				workerGuard: true,
				confirm: { scout: "ask", reviewer: "ask", worker: "ask" },
				guidance: {},
				limits: DEFAULT_LIMITS,
			});
		}
	});

	it("warns once for a bad thinking or maxConcurrency value", () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			parseSubagentConfig({ agents: { reviewer: { thinking: "hyper" } }, maxConcurrency: -7 });
			parseSubagentConfig({ agents: { reviewer: { thinking: "hyper" } }, maxConcurrency: -7 });
			expect(warn).toHaveBeenCalledTimes(2);
			const text = warn.mock.calls.map((c) => String(c[0])).join("\n");
			expect(text).toContain('"hyper" for reviewer');
			expect(text).toContain("maxConcurrency -7");
		} finally {
			warn.mockRestore();
		}
	});

	it("gives each profile the default limits: 50 turns, 15 min for scout and reviewer, 30 min for worker", () => {
		expect(parseSubagentConfig({}).limits).toEqual({
			scout: { maxTurns: 50, wallTimeMs: 900_000 },
			reviewer: { maxTurns: 50, wallTimeMs: 900_000 },
			worker: { maxTurns: 50, wallTimeMs: 1_800_000 },
		});
	});

	it("reads limits per profile over the shared limits, and a bad value falls back with one warning", () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			const raw = {
				limits: {
					maxTurns: 20,
					maxMinutes: 5,
					worker: { maxTurns: 80, maxMinutes: "long" },
					scout: { maxTurns: 0.5 },
				},
			};
			const limits = parseSubagentConfig(raw).limits;
			parseSubagentConfig(raw);
			expect(limits).toEqual({
				scout: { maxTurns: 20, wallTimeMs: 300_000 },
				reviewer: { maxTurns: 20, wallTimeMs: 300_000 },
				worker: { maxTurns: 80, wallTimeMs: 300_000 },
			});
			expect(warn).toHaveBeenCalledTimes(2);
			expect(parseSubagentConfig({ limits: { maxMinutes: 1e9 } }).limits.scout.wallTimeMs).toBe(900_000);
		} finally {
			warn.mockRestore();
		}
	});

	it("warns once for a limits value or a profile entry that is not an object", () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			expect(parseSubagentConfig({ limits: 5 }).limits).toEqual(DEFAULT_LIMITS);
			parseSubagentConfig({ limits: 5 });
			expect(warn).toHaveBeenCalledTimes(1);
			expect(warn.mock.calls[0][0]).toContain("limits 5");
			expect(parseSubagentConfig({ limits: { worker: 20 } }).limits.worker).toEqual(DEFAULT_LIMITS.worker);
			parseSubagentConfig({ limits: { worker: 20 } });
			expect(warn).toHaveBeenCalledTimes(2);
			expect(warn.mock.calls[1][0]).toContain("limits.worker 20");
			expect(warn.mock.calls[1][0]).toContain("the default 50 for maxTurns and the default 30 for maxMinutes");
		} finally {
			warn.mockRestore();
		}
	});

	it("a bad profile limit names the value that applies: the shared value or the default", () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			parseSubagentConfig({ limits: { maxTurns: 7, reviewer: { maxTurns: -3 } } });
			expect(warn.mock.calls[0][0]).toContain("the shared value 7 applies");
			parseSubagentConfig({ limits: { reviewer: { maxMinutes: -4 } } });
			expect(warn.mock.calls[1][0]).toContain("the default 15 applies");
		} finally {
			warn.mockRestore();
		}
	});

	it("gives the defaults to undefined (no file)", () => {
		expect(parseSubagentConfig(undefined).confirm).toEqual({ scout: "allow", reviewer: "allow", worker: "allow" });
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
