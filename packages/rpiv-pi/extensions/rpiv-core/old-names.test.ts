import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findOldNamePaths, formatOldNameNotice } from "./old-names.js";

describe("findOldNamePaths", () => {
	const ORIG = process.env.XDG_CONFIG_HOME;
	let root: string;
	let home: string;
	let xdg: string;
	let cwd: string;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "mono-old-names-"));
		home = join(root, "home");
		xdg = join(root, "xdg");
		cwd = join(root, "project");
		for (const d of [join(home, ".config"), xdg, cwd]) mkdirSync(d, { recursive: true });
		process.env.XDG_CONFIG_HOME = xdg;
	});

	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
		if (ORIG === undefined) delete process.env.XDG_CONFIG_HOME;
		else process.env.XDG_CONFIG_HOME = ORIG;
	});

	it("is empty when there are no old paths", () => {
		expect(findOldNamePaths(cwd, home)).toEqual([]);
	});

	it("finds old config dirs in both config roots and an old .rpiv project dir", () => {
		mkdirSync(join(xdg, "rpiv-todo"));
		mkdirSync(join(home, ".config", "rpiv-pi"));
		mkdirSync(join(cwd, ".rpiv"));
		expect(findOldNamePaths(cwd, home)).toEqual([
			[join(xdg, "rpiv-todo"), join(xdg, "mono-todo")],
			[join(home, ".config", "rpiv-pi"), join(home, ".config", "mono-pi")],
			[join(cwd, ".rpiv"), join(cwd, ".mono")],
		]);
	});

	it("skips an old path when the new one exists", () => {
		mkdirSync(join(xdg, "rpiv-todo"));
		mkdirSync(join(xdg, "mono-todo"));
		mkdirSync(join(cwd, ".rpiv"));
		mkdirSync(join(cwd, ".mono"));
		expect(findOldNamePaths(cwd, home)).toEqual([]);
	});
});

describe("formatOldNameNotice", () => {
	it("gives one mv command for each path", () => {
		const lines = formatOldNameNotice([["/a/rpiv-x", "/a/mono-x"]]);
		expect(lines.at(-1)).toBe("  mv '/a/rpiv-x' '/a/mono-x'");
	});
});
