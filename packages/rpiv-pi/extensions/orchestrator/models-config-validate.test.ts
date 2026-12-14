import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./models-config-sources.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("./models-config-sources.js")>()),
	skillCommandNames: vi.fn(() => ["commit"]),
}));

import { skillCommandNames } from "./models-config-sources.js";
import { registerModelsConfigValidation } from "./models-config-validate.js";

function writeModels(config: unknown) {
	const dir = join(process.env.HOME!, ".config", "mono-pi");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "models.json"), JSON.stringify(config), "utf-8");
}

function makePi() {
	let handler: ((event: unknown, ctx: unknown) => unknown) | undefined;
	const pi = {
		on: vi.fn((event: string, h: (...args: unknown[]) => unknown) => {
			if (event === "session_start") handler = h;
		}),
	} as unknown as ExtensionAPI;
	return { pi, fire: (ctx: unknown = { cwd: "/tmp" }) => handler?.({}, ctx) };
}

afterEach(() => {
	vi.mocked(skillCommandNames).mockReset();
	vi.mocked(skillCommandNames).mockReturnValue(["commit"]);
});

describe("models-config-validate — session_start warn-on-miss", () => {
	it("warns once for each typo'd key across all axes", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		writeModels({
			agents: { scuot: "a/b" },
			skills: { committ: "a/b" },
		});
		const { pi, fire } = makePi();
		registerModelsConfigValidation(pi);
		await fire();

		const warned = warn.mock.calls.map((c) => String(c[0]));
		expect(warned.some((w) => w.includes("agents.scuot"))).toBe(true);
		expect(warned.some((w) => w.includes("skills.committ"))).toBe(true);
		warn.mockRestore();
	});

	it("accepts a bundled brief name, such as a former named-agent key, as a brief override", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		writeModels({ agents: { "codebase-locator": "a/b", "slice-verifier": { thinking: "high" } } });
		const { pi, fire } = makePi();
		registerModelsConfigValidation(pi);
		await fire();
		expect(warn).not.toHaveBeenCalled();
		warn.mockRestore();
	});

	it("accepts a brief name from the project's .mono/briefs, not from .rpiv/briefs", async () => {
		const cwd = mkdtempSync(join(tmpdir(), "models-validate-"));
		try {
			for (const dir of [".mono", ".rpiv"]) mkdirSync(join(cwd, dir, "briefs"), { recursive: true });
			writeFileSync(join(cwd, ".mono", "briefs", "my-brief.md"), "x");
			writeFileSync(join(cwd, ".rpiv", "briefs", "old-brief.md"), "x");
			const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
			writeModels({ agents: { "my-brief": "a/b", "old-brief": "a/b", "no-such-brief": "a/b" } });
			const { pi, fire } = makePi();
			registerModelsConfigValidation(pi);
			await fire({ cwd });
			const warned = warn.mock.calls.map((c) => String(c[0]));
			expect(warned).toHaveLength(2);
			expect(warned.join("\n")).toContain("agents.no-such-brief");
			expect(warned.join("\n")).toContain("agents.old-brief");
			expect(warned.join("\n")).not.toContain("agents.my-brief");
			expect(warned[0]).toContain("a brief name");
			warn.mockRestore();
		} finally {
			rmSync(cwd, { recursive: true, force: true });
		}
	});

	it("warns for an agents key that names neither a profile nor a known brief", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		writeModels({ agents: { "no-such-brief": "a/b" } });
		const { pi, fire } = makePi();
		registerModelsConfigValidation(pi);
		await fire();
		const warned = warn.mock.calls.map((c) => String(c[0]));
		expect(warned.some((w) => w.includes("agents.no-such-brief") && w.includes("scout, worker"))).toBe(true);
		expect(warned.some((w) => w.includes("retired"))).toBe(false);
		warn.mockRestore();
	});

	it("stays silent when every key is valid", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		writeModels({
			agents: { scout: "a/b" },
			skills: { commit: "a/b" },
		});
		const { pi, fire } = makePi();
		registerModelsConfigValidation(pi);
		await fire();
		expect(warn).not.toHaveBeenCalled();
		warn.mockRestore();
	});

	it("warns only once per process even across repeated session_start", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		writeModels({ skills: { committ: "a/b" } });
		const { pi, fire } = makePi();
		registerModelsConfigValidation(pi);
		await fire();
		const afterFirst = warn.mock.calls.length;
		await fire();
		expect(warn.mock.calls.length).toBe(afterFirst);
		warn.mockRestore();
	});

	it("does nothing when no record axes are configured", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		writeModels({ defaults: "a/b" });
		const { pi, fire } = makePi();
		registerModelsConfigValidation(pi);
		await fire();
		expect(warn).not.toHaveBeenCalled();
		warn.mockRestore();
	});

	it("reports every key as unknown when the skill registry is empty, without throwing", async () => {
		// Defensive: an empty skill registry should not crash; every configured
		// key is unknown against an empty known-list.
		vi.mocked(skillCommandNames).mockReturnValue([]);
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		writeModels({ skills: { research: "a/b" } });
		const { pi, fire } = makePi();
		registerModelsConfigValidation(pi);
		await fire();
		expect(warn).toHaveBeenCalledWith(expect.stringContaining("skills.research"));
		warn.mockRestore();
	});
});
