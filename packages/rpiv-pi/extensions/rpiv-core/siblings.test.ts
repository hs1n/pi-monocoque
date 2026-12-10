import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LEGACY_SIBLINGS, resolveInstallSpec, SIBLINGS } from "./siblings.js";

describe("SIBLINGS registry", () => {
	it("contains 7 entries (mono-subagent at SIBLINGS[0] — the Agent dispatch runtime)", () => {
		expect(SIBLINGS).toHaveLength(7);
	});

	it("lists @hs1n/mono-subagent at SIBLINGS[0]", () => {
		expect(SIBLINGS[0]?.pkg).toBe("npm:@hs1n/mono-subagent");
	});

	it("does NOT list @tintinweb/pi-subagents (replaced by mono-subagent)", () => {
		expect(SIBLINGS.find((s) => s.pkg.includes("pi-subagents"))).toBeUndefined();
	});

	it("does NOT list nicobailon's unscoped pi-subagents (superseded in 0.14.0)", () => {
		expect(SIBLINGS.find((s) => s.pkg === "npm:pi-subagents")).toBeUndefined();
	});

	it("does NOT list rpiv-btw (the package is deleted; LEGACY_SIBLINGS prunes it)", () => {
		expect(SIBLINGS.find((s) => s.pkg === "npm:@hs1n/rpiv-btw")).toBeUndefined();
	});

	for (const s of SIBLINGS) {
		it(`${s.pkg} — self-match against settings.json line shape`, () => {
			expect(s.matches.test(s.pkg.replace(/^npm:/, ""))).toBe(true);
		});
		it(`${s.pkg} — case-insensitive match`, () => {
			expect(s.matches.test(s.pkg.toUpperCase().replace(/^NPM:/, ""))).toBe(true);
		});
	}

	it("rpiv-args does NOT match rpiv-args-extended (word boundary)", () => {
		const argsEntry = SIBLINGS.find((s) => s.pkg.endsWith("/rpiv-args"));
		expect(argsEntry).toBeDefined();
		expect(argsEntry?.matches.test("@hs1n/rpiv-args-extended")).toBe(false);
	});

	it("rpiv-i18n does NOT match rpiv-i18n-utils (word boundary)", () => {
		const i18nEntry = SIBLINGS.find((s) => s.pkg.endsWith("/rpiv-i18n"));
		expect(i18nEntry).toBeDefined();
		expect(i18nEntry?.matches.test("@hs1n/rpiv-i18n-utils")).toBe(false);
		expect(i18nEntry?.matches.test("@hs1n/rpiv-i18n")).toBe(true);
	});

	it("mono-subagent matches a local checkout path and NOT mono-subagent-* (word boundary)", () => {
		const entry = SIBLINGS[0];
		expect(entry?.matches.test("/home/u/pi-monocoque/packages/mono-subagent")).toBe(true);
		expect(entry?.matches.test("@hs1n/mono-subagent-utils")).toBe(false);
		expect(entry?.matches.test("@tintinweb/pi-subagents")).toBe(false);
	});

	it("every entry has non-empty pkg + provides", () => {
		for (const s of SIBLINGS) {
			expect(s.pkg.length).toBeGreaterThan(0);
			expect(s.provides.length).toBeGreaterThan(0);
		}
	});
});

describe("LEGACY_SIBLINGS registry", () => {
	it("lists nicobailon's pi-subagents for pruning (superseded by @tintinweb/pi-subagents in 0.14.0)", () => {
		const entry = LEGACY_SIBLINGS.find((l) => l.label === "pi-subagents");
		expect(entry).toBeDefined();
		expect(entry?.matches.test("npm:pi-subagents")).toBe(true);
		expect(entry?.matches.test("pi-subagents")).toBe(true);
	});

	it("pi-subagents legacy match does NOT catch @tintinweb/pi-subagents (its own legacy entry)", () => {
		const piSubagents = LEGACY_SIBLINGS.find((l) => l.label === "pi-subagents");
		expect(piSubagents?.matches.test("@tintinweb/pi-subagents")).toBe(false);
	});

	it("prunes both scoped pi-subagents dispatchers, and never mono-subagent", () => {
		const scoped = LEGACY_SIBLINGS.find((l) => l.label === "@tintinweb/pi-subagents");
		expect(scoped?.matches.test("npm:@tintinweb/pi-subagents")).toBe(true);
		expect(scoped?.matches.test("npm:@GOTGENES/pi-subagents")).toBe(true);
		expect(scoped?.matches.test("npm:@tintinweb/pi-subagents-utils")).toBe(false);
		for (const legacy of LEGACY_SIBLINGS) expect(legacy.matches.test("npm:@hs1n/mono-subagent")).toBe(false);
	});

	it("prunes rpiv-btw as an npm spec and as a local path, with a word boundary", () => {
		const btw = LEGACY_SIBLINGS.find((l) => l.label === "rpiv-btw");
		expect(btw?.matches.test("npm:@hs1n/rpiv-btw")).toBe(true);
		expect(btw?.matches.test("npm:@juicesharp/rpiv-btw")).toBe(true);
		expect(btw?.matches.test("/home/u/pi-monocoque/packages/rpiv-btw")).toBe(true);
		expect(btw?.matches.test("npm:@hs1n/rpiv-btw-extra")).toBe(false);
	});

	it("pi-subagents legacy match does NOT catch pi-subagents-legacy (word boundary)", () => {
		const piSubagents = LEGACY_SIBLINGS.find((l) => l.label === "pi-subagents");
		expect(piSubagents?.matches.test("pi-subagents-legacy")).toBe(false);
	});
});

describe("resolveInstallSpec", () => {
	it("resolves this repo's own siblings to their local package directory", () => {
		const spec = resolveInstallSpec("npm:@hs1n/rpiv-todo");
		expect(spec).not.toMatch(/^npm:/);
		expect(spec.endsWith("/packages/rpiv-todo")).toBe(true);
		expect(existsSync(join(spec, "package.json"))).toBe(true);
	});

	it("resolves every @hs1n sibling in the registry to a directory that exists", () => {
		for (const s of SIBLINGS.filter((s) => s.pkg.startsWith("npm:@hs1n/"))) {
			const spec = resolveInstallSpec(s.pkg);
			expect(spec, s.pkg).not.toMatch(/^npm:/);
			expect(existsSync(join(spec, "package.json")), spec).toBe(true);
		}
	});

	it("leaves a third-party sibling on npm", () => {
		expect(resolveInstallSpec("npm:@tintinweb/pi-subagents")).toBe("npm:@tintinweb/pi-subagents");
	});

	it("falls back to the npm spec when the package directory is absent", () => {
		expect(resolveInstallSpec("npm:@hs1n/rpiv-nonexistent")).toBe("npm:@hs1n/rpiv-nonexistent");
	});

	it("passes through a non-npm spec untouched", () => {
		expect(resolveInstallSpec("/some/local/path")).toBe("/some/local/path");
	});
});
