import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { createMockCtx, createMockPi, stubGitExec } from "@hs1n/rpiv-test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./package-checks.js", () => ({
	findMissingSiblings: vi.fn(() => []),
	findInstalledSiblings: vi.fn(() => []),
}));

// A pass-through spy, so one test can make the migration throw.
vi.mock("./agents-migration.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./agents-migration.js")>();
	return { ...actual, migrateLegacyAgents: vi.fn(actual.migrateLegacyAgents) };
});

import { migrateLegacyAgents } from "./agents-migration.js";
import { __resetSessionHooksAnnounced, registerSessionHooks } from "./session-hooks.js";

let projectDir: string;

beforeEach(() => {
	projectDir = mkdtempSync(join(tmpdir(), "rpiv-session-migration-"));
	__resetSessionHooksAnnounced();
});
afterEach(() => {
	rmSync(projectDir, { recursive: true, force: true });
});

describe("session_start hook — old agent files", () => {
	const sha = (s: string) => createHash("sha256").update(s).digest("hex");

	it("removes unchanged copies, keeps a changed one, and names it in one notice", async () => {
		const agentsDir = join(getAgentDir(), "agents");
		mkdirSync(agentsDir, { recursive: true });
		writeFileSync(join(agentsDir, "a.md"), "A");
		writeFileSync(join(agentsDir, "b.md"), "B, edited");
		writeFileSync(join(agentsDir, ".mono-managed.json"), JSON.stringify({ "a.md": sha("A"), "b.md": sha("B") }));
		try {
			const { pi, captured } = createMockPi({ exec: stubGitExec({}) as never });
			registerSessionHooks(pi);
			const ctx = createMockCtx({ cwd: projectDir, hasUI: true });
			await captured.events.get("session_start")?.[0]({ reason: "startup" } as never, ctx as never);
			expect(existsSync(join(agentsDir, "a.md"))).toBe(false);
			expect(existsSync(join(agentsDir, "b.md"))).toBe(true);
			expect(existsSync(join(agentsDir, ".mono-managed.json"))).toBe(false);
			const calls = (ctx.ui.notify as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]));
			const keptNotices = calls.filter((m) => m.includes("old agent files kept"));
			expect(keptNotices).toHaveLength(1);
			expect(keptNotices[0]).toContain(join(agentsDir, "b.md"));
			expect(calls.some((m) => m.includes("removed 1 unused agent file"))).toBe(true);
		} finally {
			rmSync(agentsDir, { recursive: true, force: true });
		}
	});

	it("a migration that throws does not escape the hook", async () => {
		vi.mocked(migrateLegacyAgents).mockImplementationOnce(() => {
			throw new Error("disk on fire");
		});
		const { pi, captured } = createMockPi({ exec: stubGitExec({}) as never });
		registerSessionHooks(pi);
		const ctx = createMockCtx({ cwd: projectDir, hasUI: true });
		await expect(
			captured.events.get("session_start")?.[0]({ reason: "startup" } as never, ctx as never),
		).resolves.toBeUndefined();
		const calls = (ctx.ui.notify as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]));
		expect(calls.some((m) => m.includes("disk on fire"))).toBe(true);
	});
});
