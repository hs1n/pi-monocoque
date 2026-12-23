import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { pruneSpillDirs, SPILL_RETENTION_MS, spillToTempFile } from "./spill.js";

describe("spillToTempFile", () => {
	it("writes the full content to a rpiv-fetch temp dir", async () => {
		const path = await spillToTempFile("full body");
		expect(path).toContain("rpiv-fetch-");
		expect(readFileSync(path, "utf-8")).toBe("full body");
		rmSync(dirname(path), { recursive: true, force: true });
	});
});

describe("pruneSpillDirs", () => {
	it("removes only old rpiv-fetch directories", async () => {
		const base = mkdtempSync(join(tmpdir(), "web-tools-prune-"));
		const oldDir = join(base, "rpiv-fetch-old");
		const freshDir = join(base, "rpiv-fetch-fresh");
		const otherDir = join(base, "other-tool-old");
		for (const dir of [oldDir, freshDir, otherDir]) mkdirSync(dir);
		const old = new Date(Date.now() - SPILL_RETENTION_MS - 1000);
		utimesSync(oldDir, old, old);
		utimesSync(otherDir, old, old);

		expect(await pruneSpillDirs(Date.now(), base)).toBe(1);
		expect(existsSync(oldDir)).toBe(false);
		expect(existsSync(freshDir)).toBe(true);
		expect(existsSync(otherDir)).toBe(true);
		rmSync(base, { recursive: true, force: true });
	});
});
