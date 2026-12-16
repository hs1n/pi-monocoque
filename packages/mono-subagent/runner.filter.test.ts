/**
 * filterExtensions is the no-recursion contract: a child keeps only the
 * extensions its profile names plus its own guard. Everything else, including
 * this package, is dropped before the child's tools are registered.
 */

import type { Extension, LoadExtensionsResult } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { BASH_GUARD_EXTENSION_NAME } from "./bash-guard.js";
import { PROFILES } from "./profiles.js";
import { filterExtensions } from "./runner.js";
import { WORKER_GUARD_EXTENSION_NAME } from "./worker-guard.js";

function base(paths: string[]): LoadExtensionsResult {
	return {
		extensions: paths.map((resolvedPath) => ({ resolvedPath }) as unknown as Extension),
		errors: [],
		runtime: {},
	} as unknown as LoadExtensionsResult;
}

const SELF = "/repo/packages/mono-subagent/index.ts";
const WEB = "/repo/packages/rpiv-web-tools/index.ts";
const OTHER = "/repo/packages/rpiv-todo/index.ts";
const BASH_GUARD = `<inline:${BASH_GUARD_EXTENSION_NAME}>`;
const WORKER_GUARD = `<inline:${WORKER_GUARD_EXTENSION_NAME}>`;

const kept = (profile: "scout" | "reviewer" | "worker", paths: string[]) =>
	filterExtensions(PROFILES[profile], base(paths)).extensions.map((e) => e.resolvedPath);

describe("filterExtensions", () => {
	it("keeps the scout bash guard and the named web tools, and drops the rest", () => {
		expect(kept("scout", [SELF, WEB, OTHER, BASH_GUARD])).toEqual([WEB, BASH_GUARD]);
	});

	it("keeps the worker guard for a worker, and drops the web tools and this package", () => {
		expect(kept("worker", [SELF, WEB, OTHER, WORKER_GUARD])).toEqual([WORKER_GUARD]);
	});

	it("keeps the same bash guard and web tools for a reviewer", () => {
		expect(kept("reviewer", [SELF, WEB, OTHER, BASH_GUARD])).toEqual([WEB, BASH_GUARD]);
		expect(kept("reviewer", [WORKER_GUARD])).toEqual([]);
	});

	it("does not keep the worker guard for a scout or reviewer, or the bash guard for a worker", () => {
		expect(kept("scout", [WORKER_GUARD])).toEqual([]);
		expect(kept("reviewer", [WORKER_GUARD])).toEqual([]);
		expect(kept("worker", [BASH_GUARD])).toEqual([]);
	});

	it("keeps the errors and runtime of the base result", () => {
		const input = base([SELF]);
		input.errors.push({ path: SELF, error: "boom" });
		const out = filterExtensions(PROFILES.scout, input);
		expect(out.errors).toEqual([{ path: SELF, error: "boom" }]);
		expect(out.runtime).toBe(input.runtime);
	});
});
