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
delete process.env.WEB_SEARCH_PROVIDER;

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

// `completeSimple` lives on the /compat entrypoint since pi 0.80; production
// code resolves it through rpiv-advisor's side-call global path, which prefers /compat, so the
// stub must be registered there for the shim to pick it up.
vi.mock("@earendil-works/pi-ai/compat", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@earendil-works/pi-ai/compat")>();
	return {
		...actual,
		completeSimple: vi.fn(),
		getSupportedThinkingLevels: vi.fn(() => ["off", "minimal", "low", "medium", "high"]),
	};
});

const ADVISOR_SYMBOL = Symbol.for("rpiv-advisor");
const I18N_SYMBOL = Symbol.for("rpiv-i18n");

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
// Cost: cold-cache resolution of the 9 dynamic imports below can exceed
// vitest's default 10s hookTimeout on the very first test of a worker. The
// hookTimeout is therefore raised in vitest.config.ts. The cost is paid once
// per worker; subsequent tests reuse the module cache and beforeEach is fast.
beforeEach(async () => {
	assertTestHome();
	delete process.env.PI_CODING_AGENT_DIR;
	delete process.env.XDG_CONFIG_HOME;
	delete process.env.WEB_SEARCH_PROVIDER;

	const todo = await import("../packages/rpiv-todo/todo.js");
	todo.__resetState();

	const advisor = await import("../packages/rpiv-advisor/advisor/index.js");
	advisor.setAdvisorModel(undefined);
	advisor.setAdvisorEffort(undefined);
	advisor.setDisabledForModels([]);
	advisor.__resetAdvisorAnnounced();

	const args = await import("../packages/rpiv-args/args.js");
	args.invalidateSkillIndex();

	const guidance = await import("../packages/rpiv-pi/extensions/rpiv-core/guidance.js");
	guidance.clearInjectionState();
	const gitContext = await import("../packages/rpiv-pi/extensions/rpiv-core/git-context.js");
	gitContext.clearGitContextCache();
	gitContext.resetInjectedMarker();
	const sessionHooks = await import("../packages/rpiv-pi/extensions/rpiv-core/session-hooks.js");
	sessionHooks.__resetSessionHooksAnnounced();
	const sessionCapture = await import("../packages/rpiv-pi/extensions/rpiv-core/session-capture.js");
	sessionCapture.__resetSessionCaptureState();
	const skillBracket = await import("../packages/rpiv-pi/extensions/rpiv-core/skill-bracket.js");
	skillBracket.__resetSkillBracketState();
	const modelsConfigModule = await import("../packages/rpiv-pi/extensions/rpiv-core/models-config.js");
	modelsConfigModule.invalidateModelsConfigCache();
	const modelsConfigValidate = await import("../packages/rpiv-pi/extensions/rpiv-core/models-config-validate.js");
	modelsConfigValidate.__resetModelsConfigValidation();

	const i18n = await import("../packages/rpiv-i18n/i18n.js");
	i18n.__resetState();

	const webToolsInterceptors = await import("../packages/rpiv-web-tools/providers/interceptors/index.js");
	webToolsInterceptors.__resetWebToolsInterceptors();

	delete (globalThis as Record<symbol, unknown>)[ADVISOR_SYMBOL];
	delete (globalThis as Record<symbol, unknown>)[I18N_SYMBOL];

	const piAgentSettings = join(process.env.HOME!, ".pi", "agent", "settings.json");
	const xdgPiAgentDir = join(process.env.HOME!, ".config", "pi", "agent");
	rmSync(piAgentSettings, { force: true });
	rmSync(xdgPiAgentDir, { recursive: true, force: true });
	// Each sibling config file, under its current `mono-*` directory name and its
	// old `rpiv-*` one, so no test inherits a config or sees the old-name notice.
	// XDG_CONFIG_HOME is deleted above, so configPath resolves under TEST_HOME.
	const siblingConfigs: Array<[name: string, file: string]> = [
		["advisor", "advisor.json"],
		["i18n", "locale.json"],
		["todo", "config.json"],
		["ask-user-question", "config.json"],
		["web-tools", "config.json"],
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
