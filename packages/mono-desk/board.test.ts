import { visibleWidth } from "@earendil-works/pi-tui";
import { makeTheme } from "@hs1n/rpiv-test-utils";
import { describe, expect, it, vi } from "vitest";
import { type BoardAction, DeskBoard } from "./board.js";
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
	...extra,
});
const snapshot = (decisions: BoardDecision[], extra: Partial<BoardSnapshot> = {}): BoardSnapshot => ({
	title: `Desk: ${decisions.length} to decide`,
	decisions,
	overview: "Desk: 2 to decide, 1 workstream, 1 session\n\nSessions:\n* me  working",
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
		expect(text()).toContain("1-9 answer");
	});

	it("answers with a number key, and with arrows then enter", () => {
		const first = board(snapshot([decision(1), decision(2)]));
		first.b.handleInput("2");
		expect(first.done).toHaveBeenCalledWith({ kind: "answer", id: 1, option: 1 });
		const second = board(snapshot([decision(1), decision(2)]));
		second.b.handleInput("\u001b[B"); // down: decision #2
		second.b.handleInput("\r"); // into its choices
		second.b.handleInput("\u001b[B"); // "No"
		second.b.handleInput("\r");
		expect(second.done).toHaveBeenCalledWith({ kind: "answer", id: 2, option: 1 });
	});

	it("types, withdraws and closes with the selected id kept", () => {
		const { b, done } = board(snapshot([decision(4)]));
		b.handleInput("t");
		b.handleInput("w");
		b.handleInput("\u001b");
		expect(done.mock.calls.map((c) => c[0])).toEqual([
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

	it("fits the key hints to a narrow screen, and lists them all on ?", () => {
		const { b } = board(snapshot([decision(1)]));
		const last = () => b.render(50).at(-1) ?? "";
		expect(last()).toMatch(/^ 1-9 answer · .* · \? keys$/);
		b.handleInput("?");
		expect(b.render(50).join("\n")).toContain("esc close");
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
