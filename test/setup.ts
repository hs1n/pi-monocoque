import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { configPath } from "@hs1n/rpiv-config";
import { beforeEach, vi } from "vitest";

const TEST_HOME = mkdtempSync(join(tmpdir(), "rpiv-test-home-"));
process.env.HOME = TEST_HOME;
process.env.USERPROFILE = TEST_HOME;
delete process.env.PI_CODING_AGENT_DIR;
delete process.env.XDG_CONFIG_HOME;
delete process.env.XDG_DATA_HOME;

// Tripwire. The beforeEach below removes files under HOME, and tests write config
// files there. Stop if HOME is not a temp dir. PI_CODING_AGENT_DIR and
// XDG_CONFIG_HOME stay unset: tests check the default paths, and with a temp HOME
// the default paths are in the temp dir.
function assertTestHome(): void {
	const home = homedir();
	let realHome: string | undefined;
	try {
		realHome = userInfo().homedir;
	} catch {
		// No passwd entry for this UID (some CI containers): the temp-dir check alone decides.
	}
	if (home === realHome || !realpathSync(home).startsWith(realpathSync(tmpdir()))) {
		throw new Error(`test/setup.ts: HOME is not a temp dir (${home}). Tests must not use the real home.`);
	}
}
assertTestHome();

// A git hook exports the variables that find the repository. In a linked worktree,
// GIT_DIR is absolute. Tests that make a temp repo then run git against the real
// repo: the commits go to the checked-out branch and `git config` writes to the
// real .git/config (core.bare=true, a test user). Remove them so that each git
// child process finds the repo from its own cwd.
for (const name of [
	"GIT_DIR",
	"GIT_WORK_TREE",
	"GIT_INDEX_FILE",
	"GIT_COMMON_DIR",
	"GIT_OBJECT_DIRECTORY",
	"GIT_ALTERNATE_OBJECT_DIRECTORIES",
	"GIT_PREFIX",
]) {
	delete process.env[name];
}

vi.mock("@earendil-works/pi-ai", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@earendil-works/pi-ai")>();
	return {
		...actual,
		getSupportedThinkingLevels: vi.fn(() => ["off", "minimal", "low", "medium", "high"]),
	};
});

// Stub `completeSimple` on the /compat entrypoint, so no test reaches a real
// provider through it. rpiv-advisor does not use /compat: it calls the host
// runtime's facade, which its tests put on the mock ctx.
vi.mock("@earendil-works/pi-ai/compat", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@earendil-works/pi-ai/compat")>();
	return {
		...actual,
		completeSimple: vi.fn(),
		getSupportedThinkingLevels: vi.fn(() => ["off", "minimal", "low", "medium", "high"]),
	};
});

const ADVISOR_SYMBOL = Symbol.for("rpiv-advisor");

// Package modules are imported dynamically inside beforeEach (NOT statically at
// the top of this file) by deliberate design — DO NOT "optimize" by hoisting.
//
// Two failure modes that hoisting re-introduces:
//
// 1. Real-homedir leak: ES module spec hoists `import` statements above all
//    other top-level statements. If these imports were static here they would
//    execute BEFORE `process.env.HOME = TEST_HOME` above, so production
//    modules' `homedir()` captures would resolve to the developer's REAL
//    $HOME — silently reading/writing actual ~/.config/* files during tests.
//
// 2. vi.mock bypass: many test files register `vi.mock("node:fs")` (or other
//    transitive mocks) and rely on being the FIRST loader of the package
//    under test. If setup.ts statically imports those packages first, the
//    package's bindings are sealed against unmocked deps and the test's
//    vi.mock never reaches the cached module.
//
// Cost: cold-cache resolution of the dynamic imports below can exceed
// vitest's default 10s hookTimeout on the very first test of a worker. The
// hookTimeout is therefore raised in vitest.config.ts. The cost is paid once
// per worker; subsequent tests reuse the module cache and beforeEach is fast.
beforeEach(async () => {
	assertTestHome();
	delete process.env.PI_CODING_AGENT_DIR;
	delete process.env.XDG_CONFIG_HOME;
	delete process.env.XDG_DATA_HOME;

	const todo = await import("../packages/rpiv-todo/todo.js");
	todo.__resetState();

	const advisor = await import("../packages/rpiv-advisor/advisor/index.js");
	advisor.setAdvisorModel(undefined);
	advisor.setAdvisorEffort(undefined);
	advisor.setDisabledForModels([]);
	advisor.__resetAdvisorAnnounced();

	// Close the desk connection and its watcher: the HOME cleanup below would
	// otherwise leave a connection open on a deleted file.
	const desk = await import("../packages/mono-desk/watcher.js");
	await desk.__resetDesk();
	// mono-goal has its own connection to the same desk file.
	const goalStore = await import("../packages/mono-goal/store.js");
	await goalStore.__resetGoalStore();
	rmSync(join(process.env.HOME!, ".local", "share", "mono-desk"), { recursive: true, force: true });

	// Close the memory connection for the same reason.
	const memory = await import("../packages/mono-memory/memory.js");
	await memory.__resetMemory();
	rmSync(join(process.env.HOME!, ".local", "share", "mono-memory"), { recursive: true, force: true });

	const storeKitSqlite = await import("../packages/mono-store-kit/sqlite.js");
	storeKitSqlite.__resetSqliteLoader();

	const webToolsInterceptors = await import("../packages/rpiv-web-tools/providers/interceptors/index.js");
	webToolsInterceptors.__resetWebToolsInterceptors();

	delete (globalThis as Record<symbol, unknown>)[ADVISOR_SYMBOL];

	// The turn scheduler keeps its queues in a globalThis slot; the reset stops its timers and drops the slot.
	const turnKit = await import("../packages/mono-turn-kit/scheduler.js");
	turnKit.__resetTurnKit();
	// The state note keeps its due sections and its providers in its own globalThis slot.
	const turnKitNote = await import("../packages/mono-turn-kit/state-note.js");
	turnKitNote.__resetStateNote();

	const piAgentSettings = join(process.env.HOME!, ".pi", "agent", "settings.json");
	const xdgPiAgentDir = join(process.env.HOME!, ".config", "pi", "agent");
	rmSync(piAgentSettings, { force: true });
	rmSync(xdgPiAgentDir, { recursive: true, force: true });
	// Each sibling config file, under its current `mono-*` directory name and its
	// old `rpiv-*` one, so no test inherits a config or sees the old-name notice.
	// XDG_CONFIG_HOME is deleted above, so configPath resolves under TEST_HOME.
	const siblingConfigs: Array<[name: string, file: string]> = [
		["advisor", "advisor.json"],
		["todo", "config.json"],
		["ask-user-question", "config.json"],
		["web-tools", "config.json"],
		["edit-guard", "config.json"],
		["bash-guard", "config.json"],
		["goal", "config.json"],
		["autoname", "config.json"],
		["turn-kit", "config.json"],
		["pi", "models.json"],
	];
	for (const [name, file] of siblingConfigs) {
		for (const prefix of ["mono-", "rpiv-"]) {
			rmSync(configPath(`${prefix}${name}`, file), { force: true, recursive: true });
		}
	}

	// Clean global agent dir parent (`~/.pi/agent/`) — not just `~/.pi/agent/agents/` —
	// so tests that place a regular file at `~/.pi/agent` can write into a
	// clean slot, and so no test inherits an empty-dir residue from a prior worker run.
	const globalAgentDir = join(process.env.HOME!, ".pi", "agent");
	rmSync(globalAgentDir, { recursive: true, force: true });
});
