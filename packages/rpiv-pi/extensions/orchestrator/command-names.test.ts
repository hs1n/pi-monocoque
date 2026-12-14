import { createMockPi } from "@hs1n/rpiv-test-utils";
import { describe, expect, it } from "vitest";
import { MSG_MODELS_USAGE } from "./rpiv-models/args.js";
import { registerRpivModelsCommand } from "./rpiv-models/index.js";
import { registerSetupCommand } from "./setup-command.js";

const COMMANDS = [
	{ name: "mono-setup", register: registerSetupCommand },
	{ name: "mono-models", register: registerRpivModelsCommand },
] as const;

describe.each(COMMANDS)("/$name", ({ name, register }) => {
	it("registers only the mono-* name, with no old rpiv-* alias", () => {
		const { pi, captured } = createMockPi();
		register(pi);
		expect([...captured.commands.keys()]).toEqual([name]);
	});
});

describe("usage text names the registered command", () => {
	it("/mono-models usage lines use /mono-models", () => {
		const usageLines = MSG_MODELS_USAGE.split("\n").filter((l) => l.trim().startsWith("/"));
		expect(usageLines.length).toBeGreaterThan(0);
		for (const line of usageLines) expect(line.trim().startsWith("/mono-models ")).toBe(true);
		expect(MSG_MODELS_USAGE).not.toContain("/rpiv-models");
	});
});
