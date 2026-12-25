import type { Usage } from "@earendil-works/pi-ai";
import { describe, expect, it, vi } from "vitest";
import {
	loadPromptText,
	recordSideCallUsage,
	resolveSideCall,
	type SideCallUsageEntry,
	type UsageHost,
} from "./index.js";

describe("resolveSideCall", () => {
	it("returns the runtime's own bound completeSimple", async () => {
		const runtime = {
			completeSimple: vi.fn(function (this: unknown) {
				expect(this).toBe(runtime);
				return Promise.resolve(undefined as never);
			}),
		};
		const completeSimple = resolveSideCall({ runtime });

		expect(completeSimple).toBeTypeOf("function");
		await completeSimple?.(undefined as never, undefined as never);
		expect(runtime.completeSimple).toHaveBeenCalledOnce();
	});

	it("returns undefined for missing or malformed runtime facades", () => {
		expect(resolveSideCall(undefined)).toBeUndefined();
		expect(resolveSideCall(null)).toBeUndefined();
		expect(resolveSideCall("not-a-registry")).toBeUndefined();
		expect(resolveSideCall({ runtime: null })).toBeUndefined();
		expect(resolveSideCall({ runtime: "not-a-runtime" })).toBeUndefined();
		expect(resolveSideCall({ runtime: { completeSimple: "not-a-function" } })).toBeUndefined();
	});

	it("returns undefined, rather than throwing, when reading the slot itself throws", () => {
		const registry = {
			get runtime(): unknown {
				throw new Error("private host shape");
			},
		};
		expect(resolveSideCall(registry)).toBeUndefined();
	});

	it("returns undefined, rather than throwing, when reading completeSimple throws", () => {
		const runtime = {
			get completeSimple(): unknown {
				throw new Error("private runtime shape");
			},
		};
		expect(resolveSideCall({ runtime })).toBeUndefined();
	});
});

const usage: Usage = {
	input: 10,
	output: 5,
	cacheRead: 3,
	cacheWrite: 2,
	totalTokens: 20,
	cost: { input: 0.1, output: 0.1, cacheRead: 0.03, cacheWrite: 0.02, total: 0.25 },
};

describe("recordSideCallUsage", () => {
	it("passes the complete record to the host's appendUsage", () => {
		const records: SideCallUsageEntry[] = [];
		const host: UsageHost = { appendUsage: (record) => records.push(record) };
		recordSideCallUsage(host, { kind: "advisor", provider: "p", model: "m", usage, note: "label" });
		expect(records).toEqual([{ kind: "advisor", provider: "p", model: "m", usage, note: "label" }]);
	});

	it("omits note when it is not given", () => {
		const appendUsage = vi.fn();
		recordSideCallUsage({ appendUsage }, { kind: "goal", provider: "p", model: "m", usage });
		expect(appendUsage).toHaveBeenCalledWith({ kind: "goal", provider: "p", model: "m", usage });
	});

	it("skips an incomplete record", () => {
		const appendUsage = vi.fn();
		const host = { appendUsage };
		recordSideCallUsage(host, { kind: "subagent", provider: "p", model: "m" });
		recordSideCallUsage(host, { kind: "subagent", provider: "", model: "m", usage });
		recordSideCallUsage(host, { kind: "subagent", provider: "p", usage });
		expect(appendUsage).not.toHaveBeenCalled();
	});

	it("ignores a host without appendUsage", () => {
		expect(() => recordSideCallUsage(undefined, { kind: "advisor", provider: "p", model: "m", usage })).not.toThrow();
		expect(() => recordSideCallUsage({}, { kind: "advisor", provider: "p", model: "m", usage })).not.toThrow();
	});

	it("swallows a throwing appendUsage", () => {
		const host: UsageHost = {
			appendUsage: () => {
				throw new Error("host storage is full");
			},
		};
		expect(() => recordSideCallUsage(host, { kind: "subagent", provider: "p", model: "m", usage })).not.toThrow();
	});
});

describe("loadPromptText", () => {
	it("reads a prompt asset and trims trailing whitespace", () => {
		expect(loadPromptText(new URL("./prompt.fixture.txt", import.meta.url))).toBe("first line\nsecond line");
	});
});
