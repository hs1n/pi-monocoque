import { existsSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { configPath, saveJsonConfig } from "./config.js";

// Guard for test/setup.ts and the package vitest.config.ts files: no test writes to the real home.
describe("test home isolation", () => {
	it("HOME is a temp dir, not the real home", () => {
		expect(homedir()).not.toBe(userInfo().homedir);
		expect(realpathSync(homedir()).startsWith(realpathSync(tmpdir()))).toBe(true);
	});

	it("a write through the real config path goes into the temp home", () => {
		const path = configPath("mono-pi", "models.json");
		expect(path).toBe(join(homedir(), ".config", "mono-pi", "models.json"));
		expect(path.startsWith(join(userInfo().homedir, ".config"))).toBe(false);
		try {
			expect(saveJsonConfig(path, { skills: { research: "a/b" } })).toBe(true);
			expect(existsSync(path)).toBe(true);
		} finally {
			rmSync(path, { force: true });
		}
	});
});
