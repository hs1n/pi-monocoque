import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	findUnknownModelKeys,
	invalidateModelsConfigCache,
	loadModelsConfig,
	type ModelsConfig,
} from "./models-config.js";

const TEST_HOME = process.env.HOME!;

describe("models-config", () => {
	describe("loadModelsConfig", () => {
		const configDir = join(TEST_HOME, ".config", "mono-pi");
		const configFilePath = join(configDir, "models.json");

		beforeEach(() => {
			mkdirSync(configDir, { recursive: true });
		});

		it("returns empty config for missing file", () => {
			expect(loadModelsConfig()).toEqual({});
		});

		it("returns empty config for malformed JSON", () => {
			writeFileSync(configFilePath, "not json", "utf-8");
			expect(loadModelsConfig()).toEqual({});
		});

		it("returns empty config for non-object JSON", () => {
			writeFileSync(configFilePath, "42", "utf-8");
			expect(loadModelsConfig()).toEqual({});
		});

		it("returns empty config for array JSON", () => {
			writeFileSync(configFilePath, "[]", "utf-8");
			expect(loadModelsConfig()).toEqual({});
		});

		it("loads a valid config with all sections", () => {
			writeFileSync(
				configFilePath,
				JSON.stringify({
					defaults: "anthropic:claude-sonnet-4-20250514",
					agents: {
						"codebase-analyzer": { model: "openai:o3-pro", thinking: "high" },
						"web-search-researcher": "anthropic:claude-sonnet-4-20250514",
					},
					skills: {
						research: { thinking: "xhigh" },
						plan: "anthropic:claude-sonnet-4-20250514",
					},
				}),
				"utf-8",
			);

			const config = loadModelsConfig();
			expect(config.defaults).toEqual({ model: "anthropic:claude-sonnet-4-20250514" });
			expect(config.agents).toBeDefined();
			expect(config.agents!["codebase-analyzer"]).toEqual({
				model: "openai:o3-pro",
				thinking: "high",
			});
			expect(config.agents!["web-search-researcher"]).toEqual({
				model: "anthropic:claude-sonnet-4-20250514",
			});
			expect(config.skills).toBeDefined();
			expect(config.skills!.research).toEqual({
				thinking: "xhigh",
				model: "anthropic:claude-sonnet-4-20250514", // cascaded from defaults
			});
			expect(config.skills!.plan).toEqual({
				model: "anthropic:claude-sonnet-4-20250514",
			});
		});

		it("cascades defaults into agent entries", () => {
			writeFileSync(
				configFilePath,
				JSON.stringify({
					defaults: "anthropic:claude-sonnet-4-20250514",
					agents: {
						"codebase-analyzer": { thinking: "high" },
					},
				}),
				"utf-8",
			);

			const config = loadModelsConfig();
			expect(config.agents!["codebase-analyzer"]).toEqual({
				model: "anthropic:claude-sonnet-4-20250514", // from defaults
				thinking: "high", // from agent override
			});
		});

		it("cascades defaults into skills entries (per-field)", () => {
			writeFileSync(
				configFilePath,
				JSON.stringify({
					defaults: "anthropic/opus",
					skills: {
						commit: { thinking: "minimal" },
					},
				}),
				"utf-8",
			);
			const config = loadModelsConfig();
			expect(config.skills!.commit).toEqual({
				model: "anthropic/opus", // from defaults
				thinking: "minimal",
			});
		});

		it("loads skills alongside agents", () => {
			writeFileSync(
				configFilePath,
				JSON.stringify({
					defaults: "anthropic/opus",
					agents: { "codebase-analyzer": "openai/gpt-5.5" },
					skills: {
						commit: "zai/glm-4-7",
						research: { model: "openai/gpt-5.5", thinking: "high" },
					},
				}),
				"utf-8",
			);
			const config = loadModelsConfig();
			expect(config.agents!["codebase-analyzer"]).toEqual({ model: "openai/gpt-5.5" });
			expect(config.skills!.commit).toEqual({ model: "zai/glm-4-7" });
			expect(config.skills!.research).toEqual({
				model: "openai/gpt-5.5",
				thinking: "high",
			});
		});

		it("treats empty `skills: {}` identically to absent `skills` (no-bleed)", () => {
			writeFileSync(configFilePath, JSON.stringify({ defaults: "anthropic/opus", skills: {} }), "utf-8");
			const config = loadModelsConfig();
			expect(config.skills).toBeUndefined();
		});

		it("strips unknown keys with additionalProperties: false", () => {
			writeFileSync(
				configFilePath,
				JSON.stringify({
					defaults: "openai:gpt-5.5",
					unknownKey: "should be stripped",
					agents: {
						"test-agent": "openai:gpt-5.5",
					},
				}),
				"utf-8",
			);

			const config = loadModelsConfig();
			expect(config).not.toHaveProperty("unknownKey");
		});

		it("warns and drops invalid thinking level", () => {
			const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

			writeFileSync(
				configFilePath,
				JSON.stringify({
					agents: {
						"test-agent": { model: "openai:gpt-5.5", thinking: "ultra" },
					},
				}),
				"utf-8",
			);

			const config = loadModelsConfig();
			expect(config.agents!["test-agent"].thinking).toBeUndefined();
			expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("unknown thinking level"));

			warnSpy.mockRestore();
		});

		it("accepts an explicit 'off' thinking level (disable reasoning)", () => {
			writeFileSync(
				configFilePath,
				JSON.stringify({ agents: { "test-agent": { model: "openai/gpt-5.5", thinking: "off" } } }),
				"utf-8",
			);
			expect(loadModelsConfig().agents!["test-agent"]).toEqual({ model: "openai/gpt-5.5", thinking: "off" });
		});

		it("accepts Pi's 'max' thinking level", () => {
			writeFileSync(
				configFilePath,
				JSON.stringify({ agents: { "test-agent": { model: "openai/gpt-5.5", thinking: "max" } } }),
				"utf-8",
			);
			expect(loadModelsConfig().agents!["test-agent"]).toEqual({ model: "openai/gpt-5.5", thinking: "max" });
		});

		it("cascades defaults.thinking 'off' into a model-only entry", () => {
			writeFileSync(
				configFilePath,
				JSON.stringify({ defaults: { thinking: "off" }, agents: { a: "openai/gpt-5.5" } }),
				"utf-8",
			);
			expect(loadModelsConfig().agents!.a).toEqual({ model: "openai/gpt-5.5", thinking: "off" });
		});

		it("round-trips maxConcurrency into the resolved config (guards the manual result copy)", () => {
			writeFileSync(configFilePath, JSON.stringify({ maxConcurrency: 8 }), "utf-8");
			const config = loadModelsConfig();
			expect(config.maxConcurrency).toBe(8);
		});

		it("round-trips the mono-subagent keys and keeps the overrides next to them", () => {
			writeFileSync(
				configFilePath,
				JSON.stringify({
					agents: { worker: "openai/gpt-5.5" },
					subagentTranscripts: false,
					workerGuard: false,
					confirmWorker: "allow",
				}),
				"utf-8",
			);
			const config = loadModelsConfig();
			expect(config).toMatchObject({ subagentTranscripts: false, workerGuard: false, confirmWorker: "allow" });
			expect(config.agents?.worker).toEqual({ model: "openai/gpt-5.5" });
		});

		it("warns about a mono-subagent key with a wrong value and passes it on as absent", () => {
			const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
			writeFileSync(
				configFilePath,
				JSON.stringify({ workerGuard: "off", confirmWorker: "yes", subagentTranscripts: 0 }),
				"utf-8",
			);
			const config = loadModelsConfig();
			expect(config.workerGuard).toBeUndefined();
			expect(config.confirmWorker).toBeUndefined();
			expect(config.subagentTranscripts).toBeUndefined();
			const messages = warn.mock.calls.map((c) => String(c[0]));
			expect(messages.some((m) => m.includes('"workerGuard"'))).toBe(true);
			expect(messages.some((m) => m.includes('"confirmWorker"') && m.includes("ask, allow, deny"))).toBe(true);
			expect(messages.some((m) => m.includes('"subagentTranscripts"'))).toBe(true);
			warn.mockRestore();
		});
	});

	describe("loadModelsConfig cache", () => {
		const configDir = join(TEST_HOME, ".config", "mono-pi");
		const configFilePath = join(configDir, "models.json");

		beforeEach(() => {
			invalidateModelsConfigCache();
			mkdirSync(configDir, { recursive: true });
		});

		it("returns cached result on second call", () => {
			writeFileSync(configFilePath, JSON.stringify({ defaults: "openai:gpt-5.5" }), "utf-8");

			const first = loadModelsConfig();
			const second = loadModelsConfig();
			expect(first).toBe(second); // strict reference equality — same object
		});

		it("re-reads after invalidateModelsConfigCache", () => {
			writeFileSync(configFilePath, JSON.stringify({ defaults: "openai:gpt-5.5" }), "utf-8");

			const first = loadModelsConfig();

			writeFileSync(configFilePath, JSON.stringify({ defaults: "anthropic:claude-sonnet-4-20250514" }), "utf-8");

			invalidateModelsConfigCache();
			const afterReset = loadModelsConfig();
			expect(afterReset).not.toBe(first); // different object — re-read
			expect(afterReset.defaults?.model).toBe("anthropic:claude-sonnet-4-20250514");
		});
	});

	describe("retired per-agent fields (extensions/tools)", () => {
		const configDir = join(TEST_HOME, ".config", "mono-pi");
		const configFilePath = join(configDir, "models.json");

		beforeEach(() => {
			mkdirSync(configDir, { recursive: true });
		});

		it("still validates a file carrying them, drops them, and warns once", () => {
			const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
			writeFileSync(
				configFilePath,
				JSON.stringify({
					defaults: { model: "a/base", tools: ["grep"] },
					agents: { scout: { model: "a/cheap", extensions: ["rpiv-web-tools"] } },
				}),
				"utf-8",
			);
			const config = loadModelsConfig();
			expect(config.defaults).toEqual({ model: "a/base" });
			expect(config.agents?.scout).toEqual({ model: "a/cheap" });
			const retired = warn.mock.calls.filter((c) => String(c[0]).includes("`extensions`/`tools` are ignored"));
			expect(retired).toHaveLength(1);
			warn.mockRestore();
		});

		it("does not warn when no entry carries them", () => {
			const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
			writeFileSync(configFilePath, JSON.stringify({ agents: { worker: "a/strong" } }), "utf-8");
			loadModelsConfig();
			expect(warn).not.toHaveBeenCalled();
			warn.mockRestore();
		});
	});

	describe("findUnknownModelKeys", () => {
		const known = {
			agents: ["codebase-analyzer", "codebase-locator"],
			skills: ["commit", "blueprint"],
		};

		it("returns [] when every key matches", () => {
			const config: ModelsConfig = {
				agents: { "codebase-analyzer": { model: "a/b" } },
				skills: { commit: { model: "a/b" } },
			};
			expect(findUnknownModelKeys(config, known)).toEqual([]);
		});

		it("flags typo'd keys across every axis as dotted paths", () => {
			const config: ModelsConfig = {
				agents: { "codebase-analzyer": { model: "a/b" } },
				skills: { committ: { model: "a/b" } },
			};
			expect(findUnknownModelKeys(config, known).sort()).toEqual(
				["agents.codebase-analzyer", "skills.committ"].sort(),
			);
		});

		it("skips an axis whose known-list is undefined (universe unknown)", () => {
			const config: ModelsConfig = { skills: { anything: { model: "a/b" } } };
			// No `skills` list provided → that axis is not validated.
			expect(findUnknownModelKeys(config, { agents: ["codebase-analyzer"] })).toEqual([]);
		});

		it("ignores defaults (no key to validate)", () => {
			const config: ModelsConfig = { defaults: { model: "a/b" } };
			expect(findUnknownModelKeys(config, known)).toEqual([]);
		});
	});
});
