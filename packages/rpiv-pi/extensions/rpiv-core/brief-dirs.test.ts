import { existsSync } from "node:fs";
import { join } from "node:path";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import { createMockPi } from "@hs1n/rpiv-test-utils";
import { describe, expect, it } from "vitest";
import { BRIEF_DIRS_EVENT as MONO_BRIEF_DIRS_EVENT } from "../../../mono-subagent/briefs.js";
import { BRIEF_DIRS_EVENT, BUNDLED_BRIEFS_DIR, registerBriefDirs } from "./brief-dirs.js";

describe("registerBriefDirs", () => {
	it("uses the same channel name as mono-subagent", () => {
		expect(BRIEF_DIRS_EVENT).toBe(MONO_BRIEF_DIRS_EVENT);
	});

	it("pushes the bundled briefs directory into a request, synchronously", () => {
		const events = createEventBus();
		registerBriefDirs(createMockPi({ events }).pi);
		const request = { dirs: [] as string[] };
		events.emit(BRIEF_DIRS_EVENT, request);
		expect(request.dirs).toEqual([BUNDLED_BRIEFS_DIR]);
		expect(existsSync(join(BUNDLED_BRIEFS_DIR, "scope-tracer.md"))).toBe(true);
	});

	it("ignores a request without a dirs array", () => {
		const events = createEventBus();
		registerBriefDirs(createMockPi({ events }).pi);
		expect(() => events.emit(BRIEF_DIRS_EVENT, null)).not.toThrow();
		expect(() => events.emit(BRIEF_DIRS_EVENT, { dirs: "x" })).not.toThrow();
	});
});
