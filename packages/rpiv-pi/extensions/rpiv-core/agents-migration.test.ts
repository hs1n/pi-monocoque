import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isSafeToDelete, migrateLegacyAgents } from "./agents-migration.js";

const hash = (s: string) => createHash("sha256").update(s).digest("hex");

let root: string;
let agentDir: string;
let globalAgents: string;
let cwd: string;
let perCwdAgents: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "rpiv-agents-migration-"));
	agentDir = join(root, "agent");
	globalAgents = join(agentDir, "agents");
	cwd = join(root, "project");
	perCwdAgents = join(cwd, ".pi", "agents");
	mkdirSync(globalAgents, { recursive: true });
	mkdirSync(perCwdAgents, { recursive: true });
});
afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

function install(dir: string, files: Record<string, string>, manifestName = ".mono-managed.json") {
	const manifest: Record<string, string> = {};
	for (const [name, content] of Object.entries(files)) {
		writeFileSync(join(dir, name), content);
		manifest[name] = hash(content);
	}
	writeFileSync(join(dir, manifestName), JSON.stringify(manifest));
	return manifest;
}

describe("migrateLegacyAgents", () => {
	it("deletes unchanged managed copies and the manifest, and keeps a changed copy and the user's own files", () => {
		install(globalAgents, { "codebase-locator.md": "A", "claim-verifier.md": "B" });
		writeFileSync(join(globalAgents, "claim-verifier.md"), "B, edited by the user");
		writeFileSync(join(globalAgents, "my-own.md"), "mine");

		const result = migrateLegacyAgents(agentDir, cwd);

		expect(result.removed).toEqual([join(globalAgents, "codebase-locator.md")]);
		expect(result.kept).toEqual([join(globalAgents, "claim-verifier.md")]);
		expect(result.errors).toEqual([]);
		expect(existsSync(join(globalAgents, "codebase-locator.md"))).toBe(false);
		expect(existsSync(join(globalAgents, "claim-verifier.md"))).toBe(true);
		expect(existsSync(join(globalAgents, "my-own.md"))).toBe(true);
		expect(existsSync(join(globalAgents, ".mono-managed.json"))).toBe(false);
		// The global dir stays: the user keeps their own agents there.
		expect(existsSync(globalAgents)).toBe(true);
	});

	it("is idempotent: a second run finds no manifest and changes nothing", () => {
		install(globalAgents, { "a.md": "A", "b.md": "B" });
		writeFileSync(join(globalAgents, "b.md"), "edited");
		migrateLegacyAgents(agentDir, cwd);
		const again = migrateLegacyAgents(agentDir, cwd);
		expect(again).toEqual({ removed: [], kept: [], errors: [] });
		expect(existsSync(join(globalAgents, "b.md"))).toBe(true);
	});

	it("reads the legacy .rpiv-managed.json name and deletes it", () => {
		install(globalAgents, { "a.md": "A" }, ".rpiv-managed.json");
		const result = migrateLegacyAgents(agentDir, cwd);
		expect(result.removed).toEqual([join(globalAgents, "a.md")]);
		expect(existsSync(join(globalAgents, ".rpiv-managed.json"))).toBe(false);
	});

	it("cleans the per-project .pi/agents copy and removes the dir when it is empty", () => {
		install(perCwdAgents, { "a.md": "A", "b.md": "B" });
		const result = migrateLegacyAgents(agentDir, cwd);
		expect(result.removed.sort()).toEqual([join(perCwdAgents, "a.md"), join(perCwdAgents, "b.md")]);
		expect(existsSync(perCwdAgents)).toBe(false);
		expect(existsSync(join(cwd, ".pi"))).toBe(true);
	});

	it("keeps a per-project dir that still holds a changed or unmanaged file", () => {
		install(perCwdAgents, { "a.md": "A" });
		writeFileSync(join(perCwdAgents, "custom.md"), "custom");
		migrateLegacyAgents(agentDir, cwd);
		expect(existsSync(join(perCwdAgents, "custom.md"))).toBe(true);
		expect(existsSync(join(perCwdAgents, "a.md"))).toBe(false);
	});

	it("keeps a file the manifest has no hash for, and never follows a path key out of the dir", () => {
		writeFileSync(join(globalAgents, "a.md"), "A");
		writeFileSync(join(root, "outside.md"), "X");
		writeFileSync(
			join(globalAgents, ".mono-managed.json"),
			JSON.stringify({ "a.md": "", "../../outside.md": hash("X"), "/etc/passwd.md": hash("X") }),
		);
		const result = migrateLegacyAgents(agentDir, cwd);
		expect(result.kept).toEqual([join(globalAgents, "a.md")]);
		expect(result.removed).toEqual([]);
		expect(existsSync(join(root, "outside.md"))).toBe(true);
	});

	it("does nothing when no dir has a manifest, and skips a listed file that is gone", () => {
		expect(migrateLegacyAgents(join(root, "missing"), join(root, "missing-cwd"))).toEqual({
			removed: [],
			kept: [],
			errors: [],
		});
		writeFileSync(join(globalAgents, ".mono-managed.json"), JSON.stringify({ "gone.md": hash("A") }));
		expect(migrateLegacyAgents(agentDir, cwd)).toEqual({ removed: [], kept: [], errors: [] });
	});

	it("records a corrupt manifest as an error, deletes it, and does not throw", () => {
		writeFileSync(join(globalAgents, "a.md"), "A");
		writeFileSync(join(globalAgents, ".mono-managed.json"), "{not json");
		const result = migrateLegacyAgents(agentDir, cwd);
		expect(result.errors).toHaveLength(1);
		expect(existsSync(join(globalAgents, "a.md"))).toBe(true);
		expect(existsSync(join(globalAgents, ".mono-managed.json"))).toBe(false);
	});
});

describe("isSafeToDelete", () => {
	it("is true only when the known hash is set and matches the file", () => {
		expect(isSafeToDelete("h", "h")).toBe(true);
		expect(isSafeToDelete("h", "other")).toBe(false);
		expect(isSafeToDelete("", "")).toBe(false);
	});
});
