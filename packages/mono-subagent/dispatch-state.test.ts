import { describe, expect, it } from "vitest";
import type { AgentToolDetails } from "./details.js";
import {
	createDispatchStore,
	foldDispatch,
	lastToolCallOf,
	MAX_DISPATCHES,
	mergeDetails,
	normalizeDetails,
	recentCallsOf,
} from "./dispatch-state.js";

function details(over: Partial<AgentToolDetails> = {}): AgentToolDetails {
	return {
		profile: "scout",
		description: "trace auth",
		phase: "running",
		toolCalls: 2,
		recentTools: ["bash"],
		recentCalls: ["bash: git log -5"],
		tokens: { input: 100, output: 50, total: 150 },
		cost: 0.001,
		durationMs: 4000,
		...over,
	};
}

describe("normalizeDetails", () => {
	it("drops malformed fields and snapshots arrays", () => {
		expect(normalizeDetails(42)).toEqual({});
		expect(
			normalizeDetails({
				profile: "bogus",
				phone: "x",
				phase: "bogus",
				tokens: null,
				recentTools: "x",
				toolCalls: "7",
				durationMs: Number.NaN,
			}),
		).toEqual({});

		const calls = ["bash: a"];
		const normalized = normalizeDetails({ recentCalls: calls, profile: "worker" });
		calls.push("read: changed");
		expect(normalized).toEqual({ profile: "worker", recentCalls: ["bash: a"] });
	});
});

describe("mergeDetails and foldDispatch", () => {
	it("drops a transcript path the final update clears", () => {
		const running = mergeDetails(undefined, details({ phase: "running", transcriptPath: "/tmp/a.jsonl" }));
		const final = mergeDetails(running, { phase: "aborted", transcriptPath: undefined });
		expect(final.transcriptPath).toBeUndefined();
		expect(mergeDetails(running, { phase: "done" }).transcriptPath).toBe("/tmp/a.jsonl");
	});

	it("merges partial updates, keeps the start time and fixes endedAt on a final phase", () => {
		const first = foldDispatch(undefined, "a", details({ phase: "queued", recentCalls: ["bash: a"] }), 1000);
		const second = foldDispatch(
			first,
			"a",
			{ phase: "running", toolCalls: 3, recentCalls: ["bash: a", "read: x"] },
			2000,
		);
		const final = foldDispatch(second, "a", { phase: "done", transcriptPath: "/tmp/a.jsonl" }, 4000);
		const last = foldDispatch(final, "a", { toolCalls: 4 }, 9000);

		expect(first).toMatchObject({ id: "a", startedAt: 1000, updatedAt: 1000 });
		expect(last).toMatchObject({
			id: "a",
			startedAt: 1000,
			updatedAt: 9000,
			endedAt: 4000,
			details: {
				description: "trace auth",
				phase: "done",
				toolCalls: 4,
				recentCalls: ["bash: a", "read: x"],
				transcriptPath: "/tmp/a.jsonl",
			},
		});
	});

	it("snapshots arrays and clears optional fields when an update deletes them", () => {
		const calls = ["bash: a"];
		const first = foldDispatch(undefined, "a", details({ recentCalls: calls, transcriptPath: "/tmp/a.jsonl" }), 0);
		calls.push("read: changed");
		expect(first.details.recentCalls).toEqual(["bash: a"]);

		const cleared = foldDispatch(first, "a", { transcriptPath: undefined }, 100);
		expect(cleared.details.transcriptPath).toBeUndefined();
	});

	it("treats an unknown phase as the previous phase and keeps the final phase on a partial update", () => {
		const running = foldDispatch(undefined, "a", details({ phase: "running" }), 0);
		const bogus = foldDispatch(running, "a", { phase: "bogus" as never }, 10);
		expect(bogus.details.phase).toBe("running");

		const done = foldDispatch(running, "a", { phase: "done" }, 100);
		const partial = foldDispatch(done, "a", { toolCalls: 3 }, 200);
		expect(partial.details.phase).toBe("done");
		expect(partial.endedAt).toBe(100);
		expect(partial.details.toolCalls).toBe(3);
	});

	it("keeps usage and the latest call across an update that has none", () => {
		const first = foldDispatch(
			undefined,
			"a",
			details({
				recentTools: ["grep"],
				recentCalls: undefined,
				tokens: { input: 0, output: 0, total: 10 },
				cost: 0.5,
			}),
			0,
		);
		const second = foldDispatch(first, "a", { phase: "running" }, 1000);
		expect(lastToolCallOf(second.details)).toBe("grep");
		expect(second.details.tokens.total).toBe(10);
		expect(second.details.cost).toBe(0.5);
	});

	it("accepts incoming records without profile or description", () => {
		const merged = mergeDetails(undefined, { phase: "queued" });
		expect(merged).toMatchObject({ profile: "scout", description: "", phase: "queued", recentTools: [] });
	});
});

describe("recent call fallback", () => {
	it("returns the recentCalls snapshots, else the recentTools of an older result, limited to the tail", () => {
		expect(recentCallsOf({ recentCalls: ["a", "b", "c"], recentTools: ["x"] }, 2)).toEqual(["b", "c"]);
		expect(recentCallsOf({ recentCalls: [], recentTools: ["x", "y"] }, 1)).toEqual(["y"]);
		expect(recentCallsOf(undefined)).toEqual([]);
		expect(lastToolCallOf({ recentCalls: ["a", " "], recentTools: ["x"] })).toBe("a");
		expect(lastToolCallOf({ recentCalls: [], recentTools: ["x", "y"] })).toBe("y");
	});
});

describe("createDispatchStore", () => {
	it("stores records in first-update order, updates in place and clears on demand", () => {
		const store = createDispatchStore();
		store.record("a", details(), 200);
		store.record("b", details(), 300);
		store.record("a", { toolCalls: 7 }, 400);
		expect(store.entries().map((e) => [e.id, e.details.toolCalls, e.startedAt])).toEqual([
			["a", 7, 200],
			["b", 2, 300],
		]);
		expect(store.has("a")).toBe(true);
		expect(store.has("missing")).toBe(false);
		store.clear();
		expect(store.entries()).toEqual([]);
		expect(store.has("a")).toBe(false);
	});

	it("keeps at most MAX_DISPATCHES and drops the oldest final dispatch first", () => {
		const store = createDispatchStore();
		for (let i = 0; i < MAX_DISPATCHES; i++) store.record(`d${i}`, details({ phase: "running" }), i);
		store.record("d25", { phase: "done" }, 60);
		store.record("extra", details(), 70);
		expect(store.entries()).toHaveLength(MAX_DISPATCHES);
		expect(store.has("d25")).toBe(false);
		expect(store.has("d0")).toBe(true);

		const fresh = createDispatchStore();
		for (let i = 0; i < MAX_DISPATCHES; i++) fresh.record(`d${i}`, details({ phase: "running" }), i);
		fresh.record("extra", details(), 70);
		expect(fresh.has("d0")).toBe(false);
		expect(fresh.has("extra")).toBe(true);
	});
});
