import { availableParallelism } from "node:os";
import { relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// The repo root. Each package has a vitest.config.ts that re-exports this file,
// so a `vitest` run from a package directory also loads test/setup.ts. Without
// it, no setup runs, HOME is the real home, and tests write the real config files.
const ROOT = fileURLToPath(new URL(".", import.meta.url));

// In a package directory, run only the tests of that package.
function includeGlob(): string {
	const rel = relative(ROOT, process.cwd());
	const [top, pkg] = rel.split(sep);
	return top === "packages" && pkg ? `packages/${pkg}/**/*.test.ts` : "packages/*/**/*.test.ts";
}

export default defineConfig({
	test: {
		root: ROOT,
		include: [includeGlob()],
		setupFiles: [fileURLToPath(new URL("./test/setup.ts", import.meta.url))],
		// setup.ts performs dynamic `await import(...)` calls inside beforeEach
		// (deliberately — see header comment in test/setup.ts). Cold-cache
		// resolution of those imports on the very first test of a worker can
		// exceed vitest's default 10s hookTimeout. Raised so the worker warm-up
		// completes inside the timer; subsequent tests reuse the module cache.
		hookTimeout: 30_000,
		// Subprocess-heavy tests (git operations, jiti resolution, config loading)
		// die just past vitest's 5s default when all workers are instrumented by
		// v8 coverage and the CPU is contended. 15s keeps real hangs fatal while
		// absorbing load-induced slowness.
		testTimeout: 15_000,
		// One fork per core saturates the CPU: every worker pays the cold import
		// of the pi-coding-agent graph under coverage instrumentation, and tests
		// that spawn subprocesses then compete with all of them. Leave headroom.
		maxWorkers: Math.max(1, Math.floor(availableParallelism() * 0.6)),
		unstubGlobals: true,
		clearMocks: true,
		restoreMocks: true,
		passWithNoTests: true,
		coverage: {
			provider: "v8",
			reporter: ["text", "html", "lcov"],
			include: ["packages/*/**/*.ts"],
			thresholds: {
				statements: 94,
				branches: 87,
				functions: 93,
				lines: 95,
			},
			// These globs are matched against the ABSOLUTE path, so an ancestor
			// directory of the checkout can match one. This checkout lives under
			// `~/.pi/agent/git/…`, which made a `**/.pi/**` entry exclude every file:
			// coverage reported 0/0, the thresholds compared nothing, and the pre-push
			// gate printed "coverage passed" while measuring nothing. Do not exclude a
			// directory named after a path segment above the repo root.
			exclude: [
				"**/node_modules/**",
				"**/.rpiv/**",
				"**/docs/**",
				"**/*.test.ts",
				"**/*.d.ts",
				// Pure barrels: index.ts files that only re-export, or whose default
				// export only calls imported register functions with no branch. This
				// is a list of barrels, not of measured files, so a new package's
				// index.ts is measured by default. Add an entry here only when the
				// file has no own logic. Do not put back a `**/index.ts` glob: many
				// index.ts files hold real extension logic (mono-goal, mono-subagent,
				// rpiv-todo, mono-bash-guard, mono-desk, ...).
				"packages/mono-guard-rules/index.ts",
				"packages/mono-sidecall/index.ts",
				"packages/mono-store-kit/index.ts",
				"packages/mono-turn-kit/index.ts",
				"packages/rpiv-advisor/index.ts",
				"packages/rpiv-advisor/advisor/index.ts",
				"packages/rpiv-ask-user-question/index.ts",
				"packages/rpiv-config/index.ts",
				"packages/test-utils/**",
				// Test-only helpers, not production surfaces.
				"packages/rpiv-ask-user-question/test-fixtures.ts",
				// The smoke harness runs the real Pi CLI by hand (npm run smoke:subagent, npm run smoke:loop), not under Vitest.
				"packages/mono-subagent/smoke/**",
				"packages/mono-loop/smoke/**",
				// The judge eval command calls a paid model (npm run eval:goal-judge); eval.ts holds its tested logic.
				"packages/mono-goal/eval/run.ts",
			],
		},
	},
});
