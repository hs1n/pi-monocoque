import { visibleWidth } from "@earendil-works/pi-tui";
import { makeTheme } from "@hs1n/rpiv-test-utils";
import { describe, expect, it, vi } from "vitest";
import { type BoardAction, CLOSE_QUIET_MS, DeskBoard } from "./board.js";
import type { BoardDecision, BoardSnapshot } from "./render.js";

const decision = (id: number, extra: Partial<BoardDecision> = {}): BoardDecision => ({
	id,
	title: `#${id} Question ${id}?`,
	meta: "api · 5m",
	overdue: false,
	header: `#${id} from api, 5m ago`,
	question: `Question ${id}?`,
	context: "",
	options: ["Yes", "No"],
	canAskBack: true,
	revision: "",
	...extra,
});
const snapshot = (decisions: BoardDecision[], extra: Partial<BoardSnapshot> = {}): BoardSnapshot => ({
	title: `Desk: ${decisions.length} to decide`,
	decisions,
	today: [],
	overview: "Desk: 2 to decide · 1 workstream · 1 session\n\nSessions:\n* me  working",
	workstreams: [],
	...extra,
});

function board(s: BoardSnapshot, options = {}) {
	const done = vi.fn<(a: BoardAction) => void>();
	const b = new DeskBoard(s, makeTheme(), done, options);
	return { b, done, text: () => b.render(100).join("\n") };
}

describe("DeskBoard", () => {
	it("shows the list, the selected decision with numbered choices, and the keys", () => {
		const { text } = board(snapshot([decision(1, { overdue: true }), decision(2)]));
		expect(text()).toContain("▸ #1 Question 1?");
		expect(text()).toContain("api · 5m · overdue");
		expect(text()).toContain("1  Yes");
		expect(text()).toContain("t  Type an answer");
		expect(text()).toContain("1-2 answer");
	});

	it("cuts a long title, not the tabs, on a narrow terminal, and keeps only the current tab narrower still", () => {
		const { b } = board(snapshot([decision(1)], { title: "Desk: 1 to decide · 12 workstreams · 3 sessions" }));
		b.handleInput("\t");
		b.handleInput("\t");
		const head = b.render(60)[0] ?? "";
		expect(head).toContain("[Workstreams]");
		expect(head).toContain("…");
		expect(visibleWidth(head)).toBeLessThanOrEqual(60);
		// Narrower still: only the current tab, with the title cut before it.
		const narrow = b.render(44)[0] ?? "";
		expect(narrow).toContain("[Workstreams]");
		expect(narrow).not.toContain("Decisions");
		expect(visibleWidth(narrow)).toBeLessThanOrEqual(44);
		expect(b.render(20)[0]).toContain("[Workstreams]");
	});

	it("hints moving only when there is another row to move to", () => {
		const { b } = board(snapshot([decision(1)]));
		const keys = () => b.render(400).at(-1) ?? "";
		expect(keys()).not.toContain("↑↓");
		b.handleInput("\t");
		expect(keys()).not.toContain("↑↓");
	});

	it("hints only the keys that do something for the selected decision", () => {
		const { b } = board(
			snapshot([
				decision(1, { options: [], canAskBack: false }),
				decision(2, { context: "Why. ".repeat(1000), snoozed: "until 10:00" }),
				decision(3, { context: "Short.", options: ["Only"] }),
			]),
		);
		const wide = () => b.render(400).at(-1) ?? "";
		expect(wide()).not.toMatch(/\d answer/);
		expect(wide()).toContain("↑↓ decision");
		expect(wide()).not.toContain("e context");
		expect(wide()).not.toContain("c ask back");
		b.handleInput("j");
		expect(wide()).toContain("1-2 answer");
		expect(wide()).toContain("e context");
		expect(wide()).toContain("s wake");
		b.handleInput("j");
		expect(wide()).toContain("1 answer");
		expect(wide()).not.toContain("e context"); // One line: nothing to unfold.
	});

	it("answers with a number key, and with arrows then enter", () => {
		const first = board(snapshot([decision(1), decision(2)]));
		first.b.handleInput("2");
		expect(first.done).toHaveBeenCalledWith({ kind: "answer", id: 1, option: 1 });
		const second = board(snapshot([decision(1), decision(2)]));
		second.b.handleInput("\u001b[B"); // down: decision #2
		second.b.handleInput("\r"); // into its choices
		// Unsure among the choices: typing an answer is named there too.
		expect(second.text()).toContain("t type");
		second.b.handleInput("\u001b[B"); // "No"
		second.b.handleInput("\r");
		expect(second.done).toHaveBeenCalledWith({ kind: "answer", id: 2, option: 1 });
	});

	it("types, withdraws and closes with the selected id kept", () => {
		// One action per board: it ends with the first.
		const actions = ["t", "w", "\u001b"].map((key) => {
			const { b, done } = board(snapshot([decision(4)]));
			b.handleInput(key);
			b.handleInput(key);
			expect(done).toHaveBeenCalledTimes(1);
			return done.mock.calls[0]?.[0];
		});
		expect(actions).toEqual([
			{ kind: "type", id: 4 },
			{ kind: "withdraw", id: 4 },
			{ kind: "close", id: 4 },
		]);
	});

	it("ignores a number past the options, so a stray key answers nothing", () => {
		const { b, done } = board(snapshot([decision(1)]));
		b.handleInput("9");
		expect(done).not.toHaveBeenCalled();
	});

	it("folds long context until e, and switches to the overview with tab", () => {
		const context = Array.from({ length: 8 }, (_, i) => `line ${i}`).join("\n");
		const { b, text } = board(snapshot([decision(1, { context })]));
		expect(text()).toContain("4 more lines (e to show)");
		b.handleInput("e");
		expect(text()).toContain("line 7");
		b.handleInput("\t");
		expect(text()).toContain("[Today]");
		b.handleInput("\t");
		expect(text()).toContain("[Workstreams]");
		expect(text()).toContain("* me  working");
		b.handleInput("1"); // no answers from the overview
	});

	it("keeps the selection on the same decision when the desk changes", () => {
		const { b, text } = board(snapshot([decision(1), decision(2), decision(3)]), { selectedId: 2 });
		expect(text()).toContain("▸ #2");
		b.update(snapshot([decision(2), decision(3)]));
		expect(text()).toContain("▸ #2");
		b.update(snapshot([decision(3)]));
		expect(text()).toContain("▸ #3");
	});

	it("keeps every Today row within the width, cutting the question before the answer", () => {
		const long = "Which database should the API use for the long-running reporting jobs?";
		const today = [
			{
				id: 1,
				title: `#1 ${long}`,
				outcome: "→ Postgres",
				meta: "api · 10:02 · you",
				withdrawn: false,
				undoable: false,
			},
			{
				id: 2,
				title: `#2 ${long}`,
				outcome: "→ SQLite",
				meta: "web · 09:40 · you",
				withdrawn: false,
				undoable: true,
			},
		];
		const { b } = board(snapshot([decision(1)], { today }));
		b.handleInput("\t");
		const rows = b.render(60).filter((l) => l.includes("#1 ") || l.includes("#2 "));
		expect(rows).toHaveLength(2);
		for (const row of rows) expect(visibleWidth(row)).toBeLessThanOrEqual(60);
		expect(rows[0]).toContain("→ Postgres");
		expect(rows[1]).toContain("→ SQLite");
	});

	it("wraps the selected workstream row so its last facts show, and cuts the others", () => {
		const long = (name: string) => ({
			name,
			status: "active" as const,
			line: `${name} · next: ${"step ".repeat(12)}· session: api · updated just now`,
			stalled: false,
			decisionIds: [],
			canAsk: true,
			asked: false,
		});
		const { b } = board(snapshot([decision(1)], { workstreams: [long("one"), long("two")] }), { view: "overview" });
		const lines = b.render(60);
		expect(lines.join(" ").replace(/\s+/g, " ")).toContain("session: api · updated just now");
		const plain = (l: string) => l.replace(/\x1b\[[0-9;]*m/g, "");
		expect(lines.map(plain).filter((l) => l.includes("two ·"))).toEqual([expect.stringMatching(/…$/)]);
		for (const l of lines) expect(visibleWidth(l)).toBeLessThanOrEqual(60);
	});

	it("acts on a workstream from its tab: edit keys, and Enter jumps to its first decision", () => {
		const workstreams = [
			{
				name: "db",
				status: "blocked" as const,
				line: "db · blocked on: DBA",
				stalled: false,
				decisionIds: [],
				canAsk: false,
				asked: false,
			},
			{
				name: "api",
				status: "active" as const,
				line: "api · 1 to decide",
				stalled: false,
				decisionIds: [2],
				canAsk: true,
				asked: false,
			},
		];
		// A row done today offers d to reopen it.
		const doneRow = { ...workstreams[1], status: "done" as const, line: "api · done", decisionIds: [] };
		const finished = board(snapshot([], { workstreams: [doneRow] }), { view: "overview" });
		finished.b.handleInput("?");
		expect(finished.text()).toContain("d reopen");
		// n and b would reopen it without the confirm: not on a done row.
		finished.b.handleInput("n");
		finished.b.handleInput("b");
		expect(finished.done).not.toHaveBeenCalled();
		expect(finished.text()).not.toContain("n next");
		finished.b.handleInput("d");
		expect(finished.done).toHaveBeenCalledWith({ kind: "workstream", name: "api", edit: "done" });
		expect(board(snapshot([]), { view: "overview" }).text()).toContain("none open: ask an agent");
		const { b, done, text } = board(snapshot([decision(1), decision(2)], { workstreams }), { view: "overview" });
		expect(text()).toContain("Workstreams:");
		expect(text()).toContain("▸ blocked db · blocked on: DBA");
		const jump = board(snapshot([decision(1), decision(2)], { workstreams }), { view: "overview" });
		jump.b.handleInput("\u001b[B"); // down to "api"
		jump.b.handleInput("\r"); // its decisions
		// The way back leads the hints, so a cut line still says it.
		expect(jump.text()).toContain("esc back to api");
		jump.b.handleInput("\u001b"); // back to the row, not out
		expect(jump.done).not.toHaveBeenCalled();
		expect(jump.text()).toContain("Workstreams:");
		// Left by a click on a tab: Esc closes again.
		jump.b.handleInput("\r");
		const head = jump.b.render(100)[0] ?? "";
		const tabX = (name: string) => head.indexOf(name);
		const clickTab = (x: number) =>
			jump.b.handleMouse({
				type: "click",
				button: "left",
				x,
				y: 0,
				screenX: x,
				screenY: 0,
				width: 100,
				height: 40,
				shift: false,
				alt: false,
				ctrl: false,
			} as never);
		clickTab(tabX("Today"));
		clickTab(tabX("Decisions"));
		jump.b.handleInput("\u001b");
		expect(jump.done).toHaveBeenCalledWith(expect.objectContaining({ kind: "close" }));
		b.handleInput("n");
		expect(done).toHaveBeenLastCalledWith({ kind: "workstream", name: "db", edit: "next" });
		const again = board(snapshot([decision(1), decision(2)], { workstreams }), {
			view: "overview",
			selectedWorkstream: "api",
		});
		expect(again.text()).toContain("▸ active  api");
		expect(again.text()).toContain("enter its decisions");
		again.b.handleInput("\r");
		expect(again.text()).toContain("▸ #2 Question 2?");
		const third = board(snapshot([decision(1)], { workstreams }), { view: "overview", selectedWorkstream: "api" });
		third.b.handleInput("c");
		expect(third.done).toHaveBeenLastCalledWith({ kind: "workstream", name: "api", edit: "ask" });
		// db has no live session: c does nothing there, and is not hinted.
		const fourth = board(snapshot([decision(1)], { workstreams }), { view: "overview" });
		fourth.b.handleInput("c");
		expect(fourth.done).not.toHaveBeenCalled();
		expect(fourth.b.render(400).at(-1)).not.toContain("c ask");
		// With a question left waiting and no session, c takes it back.
		const orphan = workstreams.map((w) => (w.name === "db" ? { ...w, asked: true } : w));
		const sixth = board(snapshot([decision(1)], { workstreams: orphan }), { view: "overview" });
		expect(sixth.b.render(400).at(-1)).toContain("c take back question");
		sixth.b.handleInput("c");
		expect(sixth.done).toHaveBeenLastCalledWith({ kind: "workstream", name: "db", edit: "ask" });
		const fifth = board(snapshot([decision(1)], { workstreams }), { view: "overview", selectedWorkstream: "api" });
		fifth.b.handleInput("d");
		expect(fifth.done).toHaveBeenLastCalledWith({ kind: "workstream", name: "api", edit: "done" });
	});

	it("fits the key hints to a narrow screen, and lists them all on ?", () => {
		const { b } = board(snapshot([decision(1)]));
		const last = () => b.render(50).at(-1) ?? "";
		expect(last()).toMatch(/^ 1-2 answer · .* · \? keys$/);
		b.handleInput("?");
		expect(b.render(50).join("\n")).toContain("esc close");
		expect(last()).toMatch(/\? fewer$/);
		b.handleInput("?");
		expect(last()).toMatch(/\? keys$/);
	});

	it("offers undo for the last answer, and closes by itself once clear and past undoing", () => {
		const undo = { id: 7, text: "Answered #7 → Yes", secondsLeft: 8 };
		const { b, done, text } = board(snapshot([], { undo }), { closeWhenClear: true });
		expect(text()).toContain("✓ Answered #7 → Yes  u undo (8s)");
		b.update(snapshot([], { undo: { ...undo, secondsLeft: 1 } }));
		expect(done).not.toHaveBeenCalled();
		b.handleInput("\t"); // Today: the user is reading, so it stays
		b.update(snapshot([]));
		expect(done).not.toHaveBeenCalled();
		vi.useFakeTimers();
		try {
			b.handleInput("\u001b[Z"); // shift+tab back to Decisions
			// A key just came: closing now would spill the next keys into the editor.
			b.update(snapshot([]));
			expect(done).not.toHaveBeenCalled();
			vi.advanceTimersByTime(CLOSE_QUIET_MS);
			b.update(snapshot([]));
		} finally {
			vi.useRealTimers();
		}
		expect(done).toHaveBeenCalledWith({ kind: "close", clear: true });
		b.handleInput("u"); // gone: no second action
		expect(done).toHaveBeenCalledTimes(1);
	});

	it("undoes from the bar, and from the Today tab only where it can", () => {
		const today = [
			{ id: 5, title: "#5 Kept?", outcome: "→ a", withdrawn: false, meta: "api · 09:00 · by you", undoable: false },
			{
				id: 4,
				title: "#4 Fresh?",
				outcome: "withdrawn",
				withdrawn: true,
				meta: "web · 09:01 · by you",
				undoable: true,
			},
		];
		const bar = board(snapshot([decision(1)], { undo: { id: 4, text: "Withdrew #4", secondsLeft: 5 } }));
		bar.b.handleInput("u");
		expect(bar.done).toHaveBeenCalledWith({ kind: "undo", id: 4 });
		const tab = board(snapshot([], { today }), { view: "today" });
		expect(tab.text()).toContain("#5 Kept? → a  api · 09:00 · by you");
		// A withdrawn one is not counted as decided.
		expect(tab.text()).toContain("1 decided, 1 withdrawn today");
		expect(board(snapshot([decision(1)], { today }), { view: "today" }).text()).toContain(
			"1 to decide · 1 decided, 1 withdrawn today",
		);
		tab.b.handleInput("u"); // #5 is past undoing
		expect(tab.done).not.toHaveBeenCalled();
		tab.b.handleInput("j");
		tab.b.handleInput("u");
		expect(tab.done).toHaveBeenCalledWith({ kind: "undo", id: 4 });
	});

	it("starts the choices on the recommended option and marks it, and snoozes with s", () => {
		const { b, done, text } = board(snapshot([decision(1, { options: ["A", "B"], recommended: 1 })]));
		expect(text()).toContain("2  B  ★ recommended");
		b.handleInput("\r");
		b.handleInput("\r");
		expect(done).toHaveBeenCalledWith({ kind: "answer", id: 1, option: 1 });
		const other = board(snapshot([decision(2, { snoozed: "snoozed until 15:20" })]));
		expect(other.text()).toContain("api · 5m · snoozed until 15:20");
		expect(other.text()).toContain("Snoozed until 15:20: out of the footer. s wakes it now.");
		other.b.handleInput("s");
		expect(other.done).toHaveBeenCalledWith({ kind: "snooze", id: 2 });
	});

	it("asks back with c only where the asker can get it, and shows the pending question", () => {
		const asked = 'You asked just now: "Why?". Waiting for api to revise it.';
		const { b, done, text } = board(snapshot([decision(1, { askedBack: asked })]));
		expect(text()).toContain(asked);
		expect(text()).toContain("c ask back");
		b.handleInput("c");
		expect(done).toHaveBeenCalledWith({ kind: "askBack", id: 1 });
		const external = board(snapshot([decision(2, { canAskBack: false })]));
		external.b.handleInput("c");
		expect(external.done).not.toHaveBeenCalled();
		expect(external.text()).not.toContain("c ask back");
	});

	it("marks a decision whose agent waits, and snoozes until tomorrow with S", () => {
		const { b, done, text } = board(snapshot([decision(1, { blocking: "idle" })]));
		expect(text()).toContain("api · 5m · stopped");
		b.handleInput("S");
		expect(done).toHaveBeenCalledWith({ kind: "snooze", id: 1, tomorrow: true });
		// S on a snoozed one wakes it, like s.
		const snoozed = board(snapshot([decision(2, { snoozed: "snoozed until 09:00" })]));
		snoozed.b.handleInput("S");
		expect(snoozed.done).toHaveBeenCalledWith({ kind: "snooze", id: 2 });
	});

	it("moves through the choices with the arrows, to Type and Withdraw, and back to the list", () => {
		const down = "\u001b[B";
		const up = "\u001b[A";
		const { b, done } = board(snapshot([decision(1), decision(2)]));
		b.handleInput("\r");
		// Yes, No, then Type an answer: past the end it stays on the last choice.
		for (let i = 0; i < 2; i++) b.handleInput(down);
		b.handleInput("\r");
		expect(done).toHaveBeenLastCalledWith({ kind: "type", id: 1 });
		const other = board(snapshot([decision(1)]));
		other.b.handleInput("\r");
		for (let i = 0; i < 9; i++) other.b.handleInput(down);
		other.b.handleInput(up);
		other.b.handleInput(down);
		other.b.handleInput("\r");
		expect(other.done).toHaveBeenLastCalledWith({ kind: "withdraw", id: 1 });
		// Left leaves the choices; the arrows then move between decisions.
		const list = board(snapshot([decision(1), decision(2)]));
		list.b.handleInput("\r");
		list.b.handleInput("\u001b[D");
		list.b.handleInput(down);
		expect(list.text()).toContain("▸ #2 Question 2?");
		list.b.handleInput(up);
		expect(list.text()).toContain("▸ #1 Question 1?");
	});

	it("takes clicks on rows, choices and tabs, and the wheel, where Pi sends them", () => {
		const { b, done, text } = board(snapshot([decision(1), decision(2)]));
		const lines = () => b.render(100);
		const at = (needle: string) => lines().findIndex((l) => l.includes(needle));
		const click = (y: number, x = 5, clickCount = 1) =>
			b.handleMouse({
				type: "click",
				button: "left",
				x,
				y,
				screenX: x,
				screenY: y,
				width: 100,
				height: 40,
				shift: false,
				alt: false,
				ctrl: false,
				clickCount,
			});
		expect(click(at("#2 Question 2?"))).toEqual({ handled: true });
		expect(text()).toContain("▸ #2 Question 2?");
		b.handleMouse({
			type: "wheel",
			button: "none",
			x: 5,
			y: 3,
			screenX: 5,
			screenY: 3,
			width: 100,
			height: 40,
			shift: false,
			alt: false,
			ctrl: false,
			wheelDelta: -1,
		});
		expect(text()).toContain("▸ #1 Question 1?");
		const today = lines()[0]?.indexOf("Today") ?? -1;
		click(0, today);
		expect(text()).toContain("[Today]");
		click(0, lines()[0]?.indexOf("Decisions") ?? -1);
		click(at("2  No"));
		expect(done).toHaveBeenCalledWith({ kind: "answer", id: 1, option: 1 });
	});

	it("explains a brand-new desk", () => {
		const { text } = board(snapshot([], { empty: "Nothing to decide yet." }));
		expect(text()).toContain("Nothing to decide yet.");
		expect(text()).toContain("clear");
	});

	it("never draws a line wider than the screen", () => {
		const { b } = board(snapshot([decision(1, { title: `#1 ${"x".repeat(300)}`, question: "y".repeat(300) })]));
		for (const line of b.render(40)) expect(visibleWidth(line)).toBeLessThanOrEqual(40);
	});
});
