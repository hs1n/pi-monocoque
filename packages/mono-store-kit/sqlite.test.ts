import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetSqliteLoader, loadSqlite, sqliteUnavailableMessage } from "./sqlite.js";

const originalEmitWarning = process.emitWarning;

beforeEach(() => {
	__resetSqliteLoader();
});

afterEach(() => {
	vi.doUnmock("node:sqlite");
	__resetSqliteLoader();
	process.emitWarning = originalEmitWarning;
});

describe("loadSqlite warning filter", () => {
	it("drops only SQLite ExperimentalWarnings and passes every other warning through", async () => {
		const passed: unknown[][] = [];
		const emit = vi.fn((...args: unknown[]) => {
			passed.push(args);
		});
		process.emitWarning = emit as unknown as typeof process.emitWarning;

		vi.doMock("node:sqlite", () => {
			// All three shapes Node accepts: type as a string, type in options,
			// and the warning's own name with no type argument.
			process.emitWarning(new Error("node:sqlite is an experimental feature"), "ExperimentalWarning");
			process.emitWarning("node:sqlite is experimental", { type: "ExperimentalWarning" });
			const named = new Error("node:sqlite warning");
			named.name = "ExperimentalWarning";
			process.emitWarning(named);

			const otherExperimental = new Error("something else");
			process.emitWarning(otherExperimental, { type: "ExperimentalWarning" });
			process.emitWarning("SQLite deprecation", "DeprecationWarning");
			return { DatabaseSync: class DatabaseSync {} };
		});

		const loaded = await loadSqlite("mono-test-store");
		expect(typeof loaded.DatabaseSync).toBe("function");
		expect(passed).toEqual([
			[expect.any(Error), { type: "ExperimentalWarning" }],
			["SQLite deprecation", "DeprecationWarning"],
		]);
		expect(process.emitWarning).toBe(emit);
	});

	it("keeps a wrapper another module installed during the import", async () => {
		vi.doMock("node:sqlite", () => {
			process.emitWarning = (() => undefined) as typeof process.emitWarning;
			return { DatabaseSync: class DatabaseSync {} };
		});

		await loadSqlite("mono-test-store");
		expect(process.emitWarning).not.toBe(originalEmitWarning);
	});
});

describe("loadSqlite availability and memo", () => {
	it("reports the consumer package when node:sqlite cannot load, and clears the failed memo", async () => {
		vi.doMock("node:sqlite", () => {
			throw new Error("Cannot find module 'node:sqlite'");
		});

		await expect(loadSqlite("mono-test-store")).rejects.toThrow(sqliteUnavailableMessage("mono-test-store"));
		await expect(loadSqlite("mono-test-store")).rejects.toThrow("mono-test-store needs Node's built-in node:sqlite");

		vi.doUnmock("node:sqlite");
		const { DatabaseSync } = await loadSqlite("mono-test-store");
		expect(typeof DatabaseSync).toBe("function");
	});

	it("memoizes the first load until the test hook clears it", async () => {
		const first = loadSqlite("mono-test-store");
		expect(loadSqlite("another-store")).toBe(first);
		await first;

		__resetSqliteLoader();
		const second = loadSqlite("mono-test-store");
		expect(second).not.toBe(first);
		await second;
	});
});
