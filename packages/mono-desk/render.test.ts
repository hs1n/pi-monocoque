import type { Decision, DeskSession, Workstream, WorkstreamEvent } from "@hs1n/mono-desk-store";
import { describe, expect, it } from "vitest";
import {
	ago,
	boardWorkstreams,
	deskOrder,
	editText,
	formatAnswerPrompt,
	formatDeskTitle,
	formatFooter,
	formatOverview,
	formatOverviewLabel,
	formatResolutionNotice,
	formatWorkstreamAskedNotice,
	formatWorkstreamAskPrompt,
	formatWorkstreamChoice,
	formatWorkstreamEvent,
	localDay,
	localDue,
	tomorrowMorning,
	withoutWayIn,
	workstreamSince,
} from "./render.js";

const now = new Date("2026-03-01T12:00:00Z");
const decision = (id: number, extra: Partial<Decision> = {}): Decision =>
	({
		id,
		question: `q${id}`,
		options: [],
		source: "pi:x",
		status: "open",
		createdAt: now.toISOString(),
		updatedAt: now.toISOString(),
		...extra,
	}) as Decision;

describe("/desk list helpers", () => {
	it("names the workstream in an ask only when the session's role is another name", () => {
		const w = { name: "api", status: "active" } as Workstream;
		const now = new Date();
		expect(formatWorkstreamAskPrompt(w, "web", now)).toBe('Ask the "web" session about "api"');
		expect(formatWorkstreamAskPrompt(w, "API", now)).toBe('Ask the "API" session');
		expect(formatWorkstreamAskedNotice(w, undefined)).toBe(
			'Asked its session about "api". Its reply shows on the workstream.',
		);
	});

	it("lists a workstream for a dialog host with its blocker before its next step, cleaned", () => {
		const w = { name: "api\u001b[2J", status: "blocked", next: "tests", blockedOn: "Bob" } as Workstream;
		expect(formatWorkstreamChoice(w)).not.toContain("\u001b");
		expect(formatWorkstreamChoice(w)).toMatch(/^api.* · blocked · blocked on: Bob$/);
		expect(formatWorkstreamChoice({ ...w, status: "active", blockedOn: undefined })).toMatch(
			/ · active · next: tests$/,
		);
	});

	it("says when the asking session hears, and how to undo on the board", () => {
		const d = decision(1, { source: "pi:s" });
		expect(formatResolutionNotice(d, { answer: "a" }, false, true)).toBe(
			"Answered #1. The asking session gets it in 10 seconds; press u to undo.",
		);
		expect(formatResolutionNotice(d, { withdraw: true }, false)).toBe(
			"Withdrew #1. The asking session gets it in 10 seconds.",
		);
		expect(formatResolutionNotice(d, { answer: "a" }, true, true)).toBe(
			"Answered #1. The asking session gets it when it is resumed.",
		);
	});

	it("puts overdue decisions first, then the oldest, and counts them in the title", () => {
		const late = decision(3, { dueAt: "2026-03-01T11:00:00Z" });
		const later = decision(1, { dueAt: "2026-03-02T00:00:00Z" });
		const ordered = deskOrder([later, decision(2), late], now);
		expect(ordered.map((d) => d.id)).toEqual([3, 1, 2]);
		expect(formatDeskTitle(ordered, now)).toBe("Desk: 3 to decide · 1 overdue");
		expect(formatDeskTitle([decision(2)], now)).toBe("Desk: 1 to decide");
	});

	it("names a waiting session once: under to decide when it asked, else under your turn", () => {
		const live = [
			{ id: "w", role: "web", status: "idle" },
			{ id: "q", role: "docs", status: "waiting" },
		] as DeskSession[];
		const footer = formatFooter({
			live,
			workstreams: [],
			sessionId: "s",
			now: now.toISOString(),
			open: [decision(1, { source: "pi:w" })],
		});
		expect(footer).toBe("! 1 to decide (web) · /desk or alt+k · your turn: docs");
		// Past four askers the rest fold into +N: a stopped one there is named under your turn.
		const many = ["a", "b", "c", "d", "e"].map((r) => ({ id: r, role: r, status: "idle" }) as DeskSession);
		expect(
			formatFooter({
				live: many,
				workstreams: [],
				sessionId: "s",
				now: now.toISOString(),
				open: many.map((m, i) => decision(i + 1, { source: `pi:${m.id}` })),
			}),
		).toBe("! 5 to decide (a, b, c, d +1) · /desk or alt+k · your turn: e");
	});

	it("keeps replies in the footer, cleaned, with the way in when nothing else shows it", () => {
		const base = { live: [], workstreams: [], sessionId: "s", now: now.toISOString(), open: [] };
		expect(formatFooter({ ...base, replied: ["api"] })).toBe("replied: api · /desk or alt+k");
		// The board is open here: the way in is moot.
		expect(formatFooter({ ...base, replied: ["api"], boardOpen: true })).toBe("replied: api");
		expect(formatFooter({ ...base, open: [decision(1)], boardOpen: true })).not.toContain("alt+k");
		expect(formatFooter({ ...base, replied: ["we\u001b[31mb"] })).not.toContain("\u001b");
		expect(formatFooter({ ...base, open: [decision(1)], replied: ["api"] })).toBe(
			"! 1 to decide · /desk or alt+k · replied: api",
		);
	});

	it("leaves snoozed decisions out of the footer and the count, and puts them last", () => {
		const later = "2026-03-01T13:00:00.000Z";
		const snoozed = decision(1, { snoozedUntil: later, dueAt: "2026-03-01T11:00:00Z" });
		const woke = decision(3, { snoozedUntil: "2026-03-01T11:00:00.000Z" });
		expect(deskOrder([snoozed, decision(2), woke], now).map((d) => d.id)).toEqual([2, 3, 1]);
		expect(formatDeskTitle([snoozed, decision(2)], now)).toBe("Desk: 1 to decide · 1 snoozed");
		const base = { live: [], workstreams: [], sessionId: "s", now: now.toISOString() };
		expect(formatFooter({ ...base, open: [snoozed] })).toBe("1 snoozed");
		expect(formatFooter({ ...base, open: [snoozed, decision(2, { source: "cli" })] })).toBe(
			"! 1 to decide (1 external) · /desk or alt+k · 1 snoozed",
		);
	});

	it("puts decisions whose agent is stopped right after the overdue ones, and snoozes until 9:00 tomorrow", () => {
		const late = decision(4, { dueAt: "2026-03-01T11:00:00Z" });
		const stopped = (d: Decision) => d.id === 3;
		expect(deskOrder([decision(1), decision(3), late], now, stopped).map((d) => d.id)).toEqual([4, 3, 1]);
		const at = tomorrowMorning(new Date(2026, 2, 1, 22, 30));
		expect([at.getDate(), at.getHours(), at.getMinutes()]).toEqual([2, 9, 0]);
	});

	it("says how long ago in words, and counts the overview entry", () => {
		expect(ago(now.toISOString(), now)).toBe("just now");
		expect(ago("2026-03-01T09:00:00Z", now)).toBe("3h ago");
		expect(formatOverviewLabel([], [])).toBe("Workstreams and sessions (0 workstreams, 0 sessions)");
	});

	it("colours the footer parts and names the way in only while something waits", () => {
		const paint = (color: string, text: string) => `<${color}>${text}</>`;
		const base = { live: [], workstreams: [], sessionId: "s", now: now.toISOString(), paint };
		expect(formatFooter({ ...base, open: [] })).toBe("<dim>desk · clear</>");
		expect(formatFooter({ ...base, open: [decision(1, { source: "a2a:peer" })] })).toBe(
			"<warning>! 1 to decide (1 external)</><dim> · </><dim>/desk or alt+k</>",
		);
	});
});

describe("notices", () => {
	it("drop their closing way in for a session whose board is open, and nothing else", () => {
		expect(withoutWayIn("New decision #1 from api: Ship? Answer it with /desk or alt+k.")).toBe(
			"New decision #1 from api: Ship?",
		);
		expect(withoutWayIn("2 new decisions on the desk. Answer them with /desk or alt+k.")).toBe(
			"2 new decisions on the desk.",
		);
		expect(withoutWayIn('Its session replied: "Done." See it with /desk.')).toBe('Its session replied: "Done."');
		// Desk text that merely ends like one, mid-notice, stays.
		expect(withoutWayIn("Ship? See it with /desk. Later.")).toBe("Ship? See it with /desk. Later.");
	});
});

describe("prompts", () => {
	it("names the question and the choices the typed answer replaces, the recommended starred", () => {
		const d = decision(2, { question: "Which DB?", options: ["Postgres", "SQLite"], recommended: 0 });
		expect(formatAnswerPrompt(d)).toBe("Your answer to #2: Which DB? (choices: Postgres ★, SQLite)");
		expect(formatAnswerPrompt(decision(3, { question: "Name?", options: [] }))).toBe("Your answer to #3: Name?");
	});
});

describe("local dates", () => {
	it("shows a date-only due as its local day, not the UTC day after", () => {
		const endOfDay = new Date(2026, 2, 1, 23, 59, 59, 999).toISOString();
		expect(localDue(endOfDay)).toBe("2026-03-01");
	});

	it("shows a due time as local date and time", () => {
		expect(localDue(new Date(2026, 2, 1, 9, 5).toISOString())).toBe("2026-03-01 09:05");
	});

	it("gives the local day of an update", () => {
		expect(localDay(new Date(2026, 2, 1, 20, 0).toISOString())).toBe("2026-03-01");
	});

	it("keeps stored text it cannot read", () => {
		expect(localDue("someday")).toBe("someday");
		expect(localDay("someday")).toBe("someday");
	});
});

describe("workstream state", () => {
	const ws = (name: string, extra: Partial<Workstream> = {}): Workstream => ({
		id: 1,
		name,
		status: "active",
		createdAt: now.toISOString(),
		updatedAt: now.toISOString(),
		...extra,
	});
	const live = [{ id: "a", role: "api", status: "working" }] as DeskSession[];
	const hoursAgo = (h: number) => new Date(now.getTime() - h * 3600_000).toISOString();

	it("shows the live session, what waits on the user, and a workstream that stalled", () => {
		const text = formatOverview({
			decisions: [
				decision(1, { workstream: "API" }),
				decision(2, { workstream: "api", snoozedUntil: hoursAgo(-1) }),
			],
			workstreams: [
				ws("api", { source: "pi:a" }),
				ws("web", { source: "pi:gone" }),
				ws("ops", { updatedAt: hoursAgo(3) }),
				ws("db", { status: "blocked", source: "pi:gone", updatedAt: hoursAgo(3) }),
			],
			sessions: live,
			now,
		});
		expect(text).toContain("active  api · 1 to decide · session: api · updated just now");
		expect(text).toContain("active  web · no session · updated");
		expect(text).toContain("active  ops · updated 3h ago (stale)");
		// Blocked is its own warning: not stale, but still no session.
		expect(text).toContain("blocked db · no session · updated 3h ago\n");
	});

	it("counts stalled workstreams in the footer", () => {
		const footer = formatFooter({
			open: [],
			live,
			workstreams: [
				ws("api", { source: "pi:a" }),
				ws("web", { source: "pi:gone" }),
				ws("ops", { updatedAt: hoursAgo(3) }),
			],
			sessionId: "a",
			now: now.toISOString(),
		});
		expect(footer).toBe("2 stalled");
	});
});

describe("workstream changes since the user left", () => {
	const at = (h: number) => new Date(now.getTime() - h * 3600_000).toISOString();
	const event = (id: number, extra: Partial<WorkstreamEvent>): WorkstreamEvent => ({
		id,
		workstream: "api",
		at: at(1),
		by: "agent",
		statusTo: "active",
		...extra,
	});

	it("starts at the last wrap-up within a day, else a day back", () => {
		expect(workstreamSince(at(14), now)).toEqual({ at: at(14), wrapped: true });
		expect(workstreamSince(at(30), now)).toEqual({ at: at(24), wrapped: false });
		expect(workstreamSince(undefined, now)).toEqual({ at: at(24), wrapped: false });
		// A mark ahead of this clock would hide every change: the last day instead.
		expect(workstreamSince(at(-2), now)).toEqual({ at: at(24), wrapped: false });
	});

	it("says nothing changed right after a wrap-up, and leaves the section out otherwise", () => {
		const base = { decisions: [], workstreams: [], sessions: [], now };
		const wrapped = formatOverview({
			...base,
			changes: { since: { at: at(1), wrapped: true }, events: [], total: 0 },
		});
		expect(wrapped).toMatch(/Since you wrapped up \(\d\d:\d\d\): no changes yet\./);
		const day = formatOverview({ ...base, changes: { since: { at: at(24), wrapped: false }, events: [], total: 0 } });
		expect(day).not.toContain("In the last day");
	});

	it("lists each change under its heading, the user's marked, the oldest counted when many", () => {
		const events = [
			event(1, { statusTo: "active", next: "schema" }),
			event(2, { statusFrom: "active", statusTo: "blocked", blockedOn: "DBA", by: "user" }),
			event(3, { statusFrom: "blocked", statusTo: "blocked", next: "" }),
			event(4, { statusFrom: "blocked", statusTo: "active", blockedOn: "" }),
			event(5, { statusFrom: "blocked", statusTo: "done", blockedOn: "", by: "user" }),
		];
		const text = formatOverview({
			decisions: [],
			workstreams: [],
			sessions: [],
			now,
			changes: { since: { at: at(14), wrapped: true }, events, total: events.length },
		});
		const clock = (iso: string) => {
			const d = new Date(iso);
			return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
		};
		expect(text).toContain(`Since you wrapped up (`);
		expect(text).toContain(`  ${clock(at(1))} api: new, active · next: schema\n`);
		expect(text).toContain("api: active → blocked · blocked on: DBA (you)");
		expect(text).toContain("api: next cleared\n");
		expect(text).toContain("api: blocked → active · unblocked\n");
		// Done from blocked: the status says the blocker is gone.
		expect(text).toContain("api: blocked → done (you)\n");
		const many = Array.from({ length: 11 }, (_, i) => event(i + 1, { next: `step ${i + 1}` }));
		const long = formatOverview({
			decisions: [],
			workstreams: [],
			sessions: [],
			now,
			changes: { since: { at: at(24), wrapped: false }, events: many, total: 120 },
		});
		expect(long).toContain("In the last day:\n  +112 earlier\n");
		expect(long).not.toContain("step 3\n");
		expect(long).toContain("step 11");
	});
});

describe("the user's edits, as the tracking agent reads them", () => {
	const e = (extra: Partial<WorkstreamEvent>): WorkstreamEvent => ({
		id: 1,
		workstream: "api",
		at: now.toISOString(),
		by: "user",
		statusFrom: "active",
		statusTo: "active",
		...extra,
	});
	it("says each change once, in words", () => {
		expect(editText(e({ next: "ship" }))).toBe('set the next step to "ship"');
		expect(editText(e({ next: "" }))).toBe("cleared the next step");
		// Done from blocked drops the blocker without "unblocked it", which reads as back at work.
		expect(editText(e({ statusFrom: "blocked", statusTo: "done", blockedOn: "" }))).toBe(
			"moved it from blocked to done",
		);
		// Done stays done: clearing its blocker is still said, so the news is not dropped.
		expect(editText(e({ statusFrom: "done", statusTo: "done", blockedOn: "" }))).toBe(
			"cleared what it is blocked on",
		);
		expect(editText(e({ statusTo: "blocked", blockedOn: "DBA" }))).toBe('marked it blocked on "DBA"');
		expect(editText(e({ statusFrom: "blocked", statusTo: "active", blockedOn: "" }))).toBe("unblocked it");
		expect(editText(e({ statusTo: "done" }))).toBe("moved it from active to done");
		expect(editText(e({ statusFrom: "waiting", statusTo: "waiting", blockedOn: "" }))).toBe(
			"cleared what it is blocked on",
		);
		expect(editText(e({ statusFrom: undefined }))).toBe("");
	});
});

describe("a reply from the tracking session", () => {
	const base: Workstream = {
		id: 1,
		name: "api",
		status: "active",
		createdAt: "2026-03-01T09:00:00.000Z",
		updatedAt: "2026-03-01T11:00:00.000Z",
	};
	it("shows on its row for a day, and a newer question takes its place", () => {
		const replied = { ...base, reply: "Friday works", repliedAt: "2026-03-01T11:50:00.000Z" };
		expect(boardWorkstreams([replied], [], [], now)[0]?.line).toContain('replied "Friday works" (10m ago)');
		const later = new Date("2026-03-02T12:00:00Z");
		expect(boardWorkstreams([replied], [], [], later)[0]?.line).not.toContain("replied");
		const asked = { ...replied, asked: "And Monday?", askedAt: "2026-03-01T11:55:00.000Z" };
		const line = boardWorkstreams([asked], [], [], now)[0]?.line ?? "";
		expect(line).toContain('you asked "And Monday?"');
		expect(line).not.toContain("replied");
		// A reply after a question not yet delivered: both show, the session has not seen the question.
		const answered = { ...asked, reply: "Monday too", repliedAt: "2026-03-01T11:58:00.000Z" };
		const both = boardWorkstreams([answered], [], [], now)[0]?.line ?? "";
		expect(both).toContain('you asked "And Monday?" (not delivered yet)');
		expect(both).toContain('replied "Monday too" (2m ago)');
	});
	it("reads as a reply in the change log", () => {
		const e: WorkstreamEvent = {
			id: 3,
			workstream: "api",
			at: "2026-03-01T11:50:00.000Z",
			by: "agent",
			statusFrom: "active",
			statusTo: "active",
			reply: "Friday works",
		};
		expect(formatWorkstreamEvent(e, now)).toMatch(/ api: replied "Friday works"$/);
		const q: WorkstreamEvent = { ...e, by: "user", reply: undefined, asked: "Ship Friday?" };
		expect(formatWorkstreamEvent(q, now)).toMatch(/ api: asked "Ship Friday\?" \(you\)$/);
		expect(formatWorkstreamEvent({ ...q, asked: "" }, now)).toMatch(/ api: took back the question \(you\)$/);
		// The session that replied, unless its role is the workstream's name again.
		expect(formatWorkstreamEvent({ ...e, role: "web" }, now)).toMatch(/ api: replied "Friday works" \(web\)$/);
		expect(formatWorkstreamEvent({ ...e, role: "API" }, now)).toMatch(/ api: replied "Friday works"$/);
	});
});
