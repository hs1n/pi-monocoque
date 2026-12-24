import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DeskError, type DeskStore, defaultDeskPath, openDesk } from "./index.js";

let dir: string;
let desk: DeskStore;
let clock: number;
const now = () => new Date(Date.UTC(2026, 0, 1) + clock++ * 1000);

beforeEach(async () => {
	dir = mkdtempSync(join(tmpdir(), "desk-"));
	clock = 0;
	desk = await openDesk({ path: join(dir, "sub", "desk.db"), now });
});

afterEach(() => {
	desk.close();
	rmSync(dir, { recursive: true, force: true });
});

describe("defaultDeskPath", () => {
	it("uses an absolute XDG_DATA_HOME, else ~/.local/share", () => {
		expect(defaultDeskPath({ XDG_DATA_HOME: "/data" })).toBe("/data/mono-desk/desk.db");
		expect(defaultDeskPath({ XDG_DATA_HOME: "relative" })).toMatch(/\.local\/share\/mono-desk\/desk\.db$/);
		expect(defaultDeskPath({})).toMatch(/\.local\/share\/mono-desk\/desk\.db$/);
	});
});

describe("openDesk", () => {
	it("creates the folder private to the user", () => {
		expect(statSync(join(dir, "sub")).mode & 0o777).toBe(0o700);
	});

	it("keeps data across opens and a second open sees the first's writes", async () => {
		desk.addDecision({ question: "Which DB?", source: "a2a:alice" });
		const other = await openDesk({ path: desk.path });
		expect(other.listDecisions().map((d) => d.question)).toEqual(["Which DB?"]);
		other.upsertWorkstream("api", { next: "write tests" });
		expect(desk.getWorkstream("API").next).toBe("write tests");
		other.close();
	});

	it("refuses a database from a newer schema", async () => {
		const { DatabaseSync } = await import("node:sqlite");
		const path = join(dir, "future.db");
		const raw = new DatabaseSync(path);
		raw.exec("PRAGMA user_version = 99");
		raw.close();
		await expect(openDesk({ path })).rejects.toThrow("newer than this code knows");
	});

	it("opens an in-memory desk", async () => {
		const memory = await openDesk({ path: ":memory:" });
		expect(memory.listDecisions()).toEqual([]);
		memory.close();
		memory.close();
	});
});

describe("decisions", () => {
	it("adds a trimmed decision with de-duplicated options", () => {
		const d = desk.addDecision({
			question: "  Postgres or SQLite? ",
			options: [" Postgres", "SQLite", "Postgres"],
			source: "a2a:alice",
			requester: "Alice",
			context: " ",
			dueAt: "2026-01-02T09:00:00Z",
			workstream: "api",
		});
		expect(d).toEqual({
			id: 1,
			question: "Postgres or SQLite?",
			options: ["Postgres", "SQLite"],
			source: "a2a:alice",
			requester: "Alice",
			dueAt: "2026-01-02T09:00:00Z",
			workstream: "api",
			status: "open",
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
		});
	});

	it("rejects empty fields, empty options and a bad due date", () => {
		expect(() => desk.addDecision({ question: " ", source: "x" })).toThrow("question is empty");
		expect(() => desk.addDecision({ question: "q", source: "" })).toThrow("source is empty");
		expect(() => desk.addDecision({ question: "q", source: "x", options: ["a", ""] })).toThrow("an option is empty");
		expect(() => desk.addDecision({ question: "q", source: "x", dueAt: "soon" })).toThrow("not a date");
	});

	it("lists open decisions oldest first, and by status", () => {
		desk.addDecision({ question: "a", source: "x" });
		desk.addDecision({ question: "b", source: "x" });
		desk.addDecision({ question: "c", source: "x" });
		desk.answerDecision(2, "yes", "user");
		desk.withdrawDecision(3);
		expect(desk.listDecisions().map((d) => d.question)).toEqual(["a"]);
		expect(desk.listDecisions("decided").map((d) => d.question)).toEqual(["b"]);
		expect(desk.listDecisions("withdrawn").map((d) => d.question)).toEqual(["c"]);
		expect(desk.listDecisions("all")).toHaveLength(3);
		expect(() => desk.listDecisions("bogus" as never)).toThrow("unknown decision status");
	});

	it("records who answered, and refuses to answer twice", () => {
		desk.addDecision({ question: "q", source: "x" });
		const decided = desk.answerDecision(1, " Postgres ", "agent");
		expect(decided).toMatchObject({ status: "decided", answer: "Postgres", answeredBy: "agent" });
		expect(decided.updatedAt).not.toBe(decided.createdAt);
		expect(() => desk.answerDecision(1, "SQLite", "user")).toThrow("decision #1 is decided, not open");
		expect(() => desk.withdrawDecision(1)).toThrow("not open");
		expect(() => desk.answerDecision(99, "a", "user")).toThrow("decision #99 not found");
	});

	it("rejects an empty answer", () => {
		desk.addDecision({ question: "q", source: "x" });
		expect(() => desk.answerDecision(1, "  ", "user")).toThrow(DeskError);
		expect(desk.getDecision(1).status).toBe("open");
	});

	it("stores hostile text as data", () => {
		const question = "'); DROP TABLE decisions; -- \u001b[31m";
		desk.addDecision({ question, source: "a2a:mallory" });
		expect(desk.getDecision(1).question).toBe(question.trim());
		expect(desk.listDecisions()).toHaveLength(1);
	});
});

describe("workstreams", () => {
	it("creates, then patches only the given fields, matching names case-insensitively", () => {
		const created = desk.upsertWorkstream(" API ", { owner: "me", next: "design" });
		expect(created).toMatchObject({ id: 1, name: "API", owner: "me", status: "active", next: "design" });
		const updated = desk.upsertWorkstream("api", { status: "blocked", blockedOn: "Bob's review", next: null });
		expect(updated).toMatchObject({ name: "API", owner: "me", status: "blocked", blockedOn: "Bob's review" });
		expect(updated.next).toBeUndefined();
		expect(desk.upsertWorkstream("API")).toEqual(updated);
	});

	it("lists most recently updated first and hides done unless asked", () => {
		desk.upsertWorkstream("a");
		desk.upsertWorkstream("b");
		desk.upsertWorkstream("c", { status: "done" });
		desk.upsertWorkstream("a", { next: "x" });
		expect(desk.listWorkstreams().map((w) => w.name)).toEqual(["a", "b"]);
		expect(desk.listWorkstreams({ includeDone: true }).map((w) => w.name)).toEqual(["a", "c", "b"]);
	});

	it("rejects an empty name, an unknown status and a missing workstream", () => {
		expect(() => desk.upsertWorkstream(" ")).toThrow("name is empty");
		expect(() => desk.upsertWorkstream("a", { status: "paused" as never })).toThrow("unknown workstream status");
		expect(() => desk.getWorkstream("nope")).toThrow('workstream "nope" not found');
	});
});

describe("dataVersion", () => {
	it("changes when another connection commits", async () => {
		const other = await openDesk({ path: desk.path });
		const before = desk.dataVersion();
		desk.addDecision({ question: "mine", source: "x" });
		expect(desk.dataVersion()).toBe(before);
		other.addDecision({ question: "theirs", source: "x" });
		expect(desk.dataVersion()).not.toBe(before);
		other.close();
	});
});
