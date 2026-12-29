/**
 * The `/desk` board: one screen for the whole desk in the TUI. The list of
 * open decisions sits on top, the selected one below it with its context and
 * its choices. Tab moves to what was decided today, then to the workstreams and
 * sessions. A number key answers with that option; Enter opens the choices of
 * the selected decision; `u` takes back an answer while the asking session has
 * not been told yet.
 *
 * The board only lays out and colours: every string comes from render.ts,
 * already clean. It never writes the desk. It ends with a `BoardAction`, and
 * command.ts records it and mounts the board again.
 */

import {
	matchesKey,
	type TuiMouseEvent,
	type TuiMouseEventResult,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { clean } from "@hs1n/mono-store-kit";
import {
	BLOCKING_TEXT,
	type BoardDecision,
	type BoardResolved,
	type BoardSnapshot,
	type BoardWorkstream,
} from "./render.js";

/** What the user changes on a workstream: its keys `d`, `n`, `b` and `c`. */
export type WorkstreamEdit = "done" | "next" | "blocked" | "ask";

/** What the user chose; `close` also for Escape. */
export type BoardAction =
	| { kind: "answer"; id: number; option: number }
	| { kind: "type"; id: number }
	| { kind: "withdraw"; id: number }
	| { kind: "undo"; id: number }
	/** Ask the asking session a question about it. */
	| { kind: "askBack"; id: number }
	/** Put off for an hour (or `tomorrow`: until 09:00), or bring back a snoozed one. */
	| { kind: "snooze"; id: number; tomorrow?: boolean }
	/** On the Workstreams tab: mark it done, set its next step or what it waits on, or ask its session. */
	| { kind: "workstream"; name: string; edit: WorkstreamEdit }
	/** `clear`: closed by itself, the last decision made and past undoing. */
	| { kind: "close"; id?: number; clear?: boolean };

export type BoardView = "decisions" | "today" | "overview";

/** Tab order. */
const VIEWS: readonly BoardView[] = ["decisions", "today", "overview"];
const VIEW_LABELS: Record<BoardView, string> = { decisions: "Decisions", today: "Today", overview: "Workstreams" };

/** The parts of Pi's theme the board uses. */
export interface BoardTheme {
	fg(
		color: "accent" | "warning" | "error" | "dim" | "muted" | "text" | "borderMuted" | "success",
		text: string,
	): string;
	bg(color: "selectedBg", text: string): string;
	bold(text: string): string;
}

/** What a rendered line is, for the mouse: Pi sends mouse events in fullscreen mode only. */
type LineTarget =
	| { kind: "row"; index: number }
	| { kind: "choice"; index: number }
	| { kind: "today"; index: number }
	| { kind: "workstream"; index: number };

export interface BoardOptions {
	/** Keep this decision selected when the board opens again. */
	selectedId?: number;
	/** Keep this workstream selected on the Workstreams tab. */
	selectedWorkstream?: string;
	view?: BoardView;
	/** Close by itself once nothing is open and nothing can be undone: set after an answer. */
	closeWhenClear?: boolean;
}

/** At most this many list rows; the window follows the selection. */
const LIST_ROWS = 8;
/** The selected workstream row wraps onto at most this many lines. */
const SELECTED_ROW_LINES = 3;
/** Context lines shown before `e` expands it. */
const CONTEXT_ROWS = 4;
/** The fixed choices after a decision's own options. */
const TYPE_CHOICE = "Type an answer";
const WITHDRAW_CHOICE = "Withdraw";

/** A clear board closes itself only once no key came for this long (the next refresh retries). */
export const CLOSE_QUIET_MS = 3000;

export class DeskBoard {
	private readonly done: (action: BoardAction) => void;
	private snapshot: BoardSnapshot;
	private selected = 0;
	private view: BoardView;
	/** "list": arrows move between decisions; "choices": between the selected one's choices. */
	private focus: "list" | "choices" = "list";
	private choice = 0;
	private expanded = false;
	/** Whether the selected decision's context is longer than its rows (set while rendering). */
	private contextFolds = false;
	/** `?` lists every key, for a screen too narrow for the hint line. */
	private showKeys = false;
	private todaySelected = 0;
	private workSelected = 0;
	private readonly closeWhenClear: boolean;
	/** When the last key came: a self-close waits out typing, so keys never spill into the editor. */
	private lastKeyAt = 0;
	/** The workstream whose Enter jumped to its decisions: Esc goes back there, not out. */
	private fromWorkstream: string | undefined;

	/** The way back after a jump, first in the hints so a cut line still says it. */
	private backHint(name: string): string {
		return `esc back to ${truncateToWidth(clean(name), 20, "…")}`;
	}
	/** `done` was called: the board is going away, and ignores keys and updates. */
	private finished = false;
	private cache?: { width: number; lines: string[] };
	/** Filled by the last render: line index → target, and the tabs' columns on line 0. */
	private targets = new Map<number, LineTarget>();
	private tabColumns: Array<{ from: number; to: number; view: BoardView }> = [];
	/** The choice lines of the last detail, relative to its first line. */
	private choiceLines = new Map<number, number>();

	constructor(
		snapshot: BoardSnapshot,
		private readonly theme: BoardTheme,
		done: (action: BoardAction) => void,
		options: BoardOptions = {},
	) {
		this.done = (action) => {
			if (this.finished) return;
			this.finished = true;
			done(action);
		};
		this.closeWhenClear = options.closeWhenClear ?? false;
		this.snapshot = snapshot;
		this.view = options.view ?? "decisions";
		const index = snapshot.decisions.findIndex((d) => d.id === options.selectedId);
		this.selected = Math.max(index, 0);
		this.workSelected = Math.max(
			0,
			snapshot.workstreams.findIndex((w) => w.name === options.selectedWorkstream),
		);
	}

	/** New desk data (another process wrote): keep the selection on the same decision. */
	update(snapshot: BoardSnapshot): void {
		const id = this.current()?.id;
		const workstream = this.workCurrent()?.name;
		this.snapshot = snapshot;
		const work = snapshot.workstreams.findIndex((w) => w.name === workstream);
		this.workSelected = work >= 0 ? work : Math.min(this.workSelected, Math.max(0, snapshot.workstreams.length - 1));
		const index = snapshot.decisions.findIndex((d) => d.id === id);
		if (index >= 0) this.selected = index;
		else {
			this.selected = Math.min(this.selected, Math.max(0, snapshot.decisions.length - 1));
			this.focus = "list";
			this.expanded = false;
		}
		this.choice = Math.min(this.choice, Math.max(0, this.choices().length - 1));
		this.todaySelected = Math.min(this.todaySelected, Math.max(0, snapshot.today.length - 1));
		this.invalidate();
		// Not while the user looks at another tab: they opened it on purpose.
		if (
			this.closeWhenClear &&
			this.view === "decisions" &&
			snapshot.decisions.length === 0 &&
			!snapshot.undo &&
			Date.now() - this.lastKeyAt >= CLOSE_QUIET_MS
		) {
			this.done({ kind: "close", clear: true });
		}
	}

	invalidate(): void {
		this.cache = undefined;
	}

	private workCurrent(): BoardWorkstream | undefined {
		return this.snapshot.workstreams[this.workSelected];
	}

	private todayCurrent(): BoardResolved | undefined {
		return this.snapshot.today[this.todaySelected];
	}

	private current(): BoardDecision | undefined {
		return this.snapshot.decisions[this.selected];
	}

	private choices(): string[] {
		const d = this.current();
		return d ? [...d.options, TYPE_CHOICE, WITHDRAW_CHOICE] : [];
	}

	private pick(index: number): void {
		const d = this.current();
		if (!d) return;
		if (index < d.options.length) this.done({ kind: "answer", id: d.id, option: index });
		else if (index === d.options.length) this.done({ kind: "type", id: d.id });
		else this.done({ kind: "withdraw", id: d.id });
	}

	handleInput(data: string): void {
		if (this.finished) return;
		this.lastKeyAt = Date.now();
		const d = this.current();
		if (matchesKey(data, "escape")) {
			if (this.focus === "choices") this.focus = "list";
			else if (this.fromWorkstream !== undefined && this.view === "decisions") {
				this.fromWorkstream = undefined;
				this.view = "overview";
			} else {
				this.done({ kind: "close", id: d?.id });
				return;
			}
		} else if (data === "q" && this.focus === "list") {
			this.done({ kind: "close", id: d?.id });
			return;
		} else if (data === "?") {
			this.showKeys = !this.showKeys;
		} else if (matchesKey(data, "tab") || matchesKey(data, "shift+tab")) {
			const step = matchesKey(data, "shift+tab") ? VIEWS.length - 1 : 1;
			this.view = VIEWS[(VIEWS.indexOf(this.view) + step) % VIEWS.length] ?? "decisions";
			this.focus = "list";
			this.fromWorkstream = undefined;
		} else if (data === "u") {
			const id = this.view === "today" ? this.todayCurrent()?.id : this.snapshot.undo?.id;
			const undoable = this.view === "today" ? this.todayCurrent()?.undoable : id !== undefined;
			if (id === undefined || !undoable) return;
			this.done({ kind: "undo", id });
			return;
		} else if (this.view === "today") {
			const count = this.snapshot.today.length;
			if (count === 0) return;
			if (matchesKey(data, "up") || data === "k") this.todaySelected = (this.todaySelected - 1 + count) % count;
			else if (matchesKey(data, "down") || data === "j") this.todaySelected = (this.todaySelected + 1) % count;
			else return;
		} else if (this.view === "overview") {
			const w = this.workCurrent();
			const count = this.snapshot.workstreams.length;
			if (!w) return;
			if (matchesKey(data, "up") || data === "k") this.workSelected = (this.workSelected - 1 + count) % count;
			else if (matchesKey(data, "down") || data === "j") this.workSelected = (this.workSelected + 1) % count;
			// A done row takes d (reopen), c and Enter: n or b would reopen it without the confirm.
			else if (
				(w.status !== "done" && (data === "n" || data === "b")) ||
				data === "d" ||
				(data === "c" && (w.canAsk || w.asked))
			) {
				const edit = data === "n" ? "next" : data === "b" ? "blocked" : data === "c" ? "ask" : "done";
				this.done({ kind: "workstream", name: w.name, edit });
				return;
			} else if (matchesKey(data, "enter") && w.decisionIds.length > 0) {
				// Its decisions are on the first tab: go to the first one.
				const at = this.snapshot.decisions.findIndex((x) => x.id === w.decisionIds[0]);
				if (at < 0) return;
				this.view = "decisions";
				this.focus = "list";
				this.fromWorkstream = w.name;
				this.moveTo(at);
			} else return;
		} else if (!d) {
			return;
		} else if (/^[1-9]$/.test(data)) {
			const index = Number(data) - 1;
			if (index < d.options.length) {
				this.pick(index);
				return;
			}
		} else if (data === "t") {
			this.done({ kind: "type", id: d.id });
			return;
		} else if (data === "w") {
			this.done({ kind: "withdraw", id: d.id });
			return;
		} else if (data === "c") {
			if (!d.canAskBack) return;
			this.done({ kind: "askBack", id: d.id });
			return;
		} else if (data === "s" || data === "S") {
			this.done(
				data === "S" && !d.snoozed ? { kind: "snooze", id: d.id, tomorrow: true } : { kind: "snooze", id: d.id },
			);
			return;
		} else if (data === "e" && this.contextFolds) {
			this.expanded = !this.expanded;
		} else if (matchesKey(data, "up") || data === "k") {
			if (this.focus === "choices") this.choice = Math.max(0, this.choice - 1);
			else this.moveTo(this.selected - 1);
		} else if (matchesKey(data, "down") || data === "j") {
			if (this.focus === "choices") this.choice = Math.min(this.choices().length - 1, this.choice + 1);
			else this.moveTo(this.selected + 1);
		} else if (matchesKey(data, "enter") || matchesKey(data, "right")) {
			if (this.focus === "choices") {
				this.pick(this.choice);
				return;
			}
			this.focus = "choices";
			// On the asker's pick, so agreeing is Enter twice.
			this.choice = d.recommended ?? 0;
		} else if (matchesKey(data, "left") && this.focus === "choices") {
			this.focus = "list";
		} else return;
		this.invalidate();
	}

	private moveTo(index: number): void {
		const count = this.snapshot.decisions.length;
		if (count === 0) return;
		this.selected = (index + count) % count;
		this.expanded = false;
	}

	render(width: number): string[] {
		if (this.cache?.width === width) return this.cache.lines;
		this.targets = new Map();
		const lines =
			this.view === "overview"
				? this.renderOverview(width)
				: this.view === "today"
					? this.renderToday(width)
					: this.renderDecisions(width);
		const fitted = lines.map((line) => truncateToWidth(line, width));
		this.cache = { width, lines: fitted };
		return fitted;
	}

	private rule(width: number): string {
		return this.theme.fg("borderMuted", "─".repeat(Math.max(0, width)));
	}

	private tabs(): string {
		const tab = (label: string, on: boolean) =>
			on ? this.theme.fg("accent", this.theme.bold(`[${label}]`)) : this.theme.fg("dim", ` ${label} `);
		return VIEWS.map((v) => tab(VIEW_LABELS[v], this.view === v)).join(" ");
	}

	private head(width: number, title: string): string[] {
		// The tabs say where the user is: on a narrow terminal the title is cut, not them;
		// narrower still, only the current tab shows (Tab still switches; no tab to click).
		const all = this.tabs();
		const compact = width - visibleWidth(all) - 2 < 10;
		const right = compact ? this.theme.fg("accent", this.theme.bold(`[${VIEW_LABELS[this.view]}]`)) : all;
		const room = width - visibleWidth(right) - 2;
		const full = ` ${this.theme.fg("accent", this.theme.bold("Desk"))}  ${title}`;
		// Too narrow for any title: just the current tab.
		const left = visibleWidth(full) <= room ? full : room >= 2 ? truncateToWidth(full, room, "…") : "";
		const gap = Math.max(1, width - visibleWidth(left) - visibleWidth(right) - 1);
		// Each tab is its label plus two columns, one space apart.
		let x = visibleWidth(left) + gap;
		this.tabColumns = (compact ? [] : VIEWS).map((view) => {
			const to = x + VIEW_LABELS[view].length + 2;
			const range = { from: x, to, view };
			x = to + 1;
			return range;
		});
		return [`${left}${" ".repeat(gap)}${right}`, this.rule(width)];
	}

	/**
	 * Fullscreen mode only (the terminal keeps the mouse otherwise), and every
	 * action has a key: click a tab, a row to select it (twice to open its
	 * choices), a choice to pick it; the wheel moves the selection.
	 */
	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (this.finished) return undefined;
		this.lastKeyAt = Date.now();
		if (event.type === "wheel") {
			const step = (event.wheelDelta ?? 0) < 0 ? -1 : 1;
			if (this.view === "today") {
				const count = this.snapshot.today.length;
				if (count > 0) this.todaySelected = (this.todaySelected + step + count) % count;
			} else if (this.view === "overview") {
				const count = this.snapshot.workstreams.length;
				if (count > 0) this.workSelected = (this.workSelected + step + count) % count;
			} else if (this.view === "decisions" && this.focus === "list") this.moveTo(this.selected + step);
			else if (this.focus === "choices") {
				this.choice = Math.min(this.choices().length - 1, Math.max(0, this.choice + step));
			}
			this.invalidate();
			return { handled: true };
		}
		if (event.type !== "click" || event.button !== "left") return undefined;
		if (event.y === 0) {
			const tab = this.tabColumns.find((t) => event.x >= t.from && event.x < t.to);
			if (!tab) return undefined;
			this.view = tab.view;
			this.focus = "list";
			this.fromWorkstream = undefined;
			this.invalidate();
			return { handled: true };
		}
		const target = this.targets.get(event.y);
		if (!target) return undefined;
		if (target.kind === "row") {
			if (target.index !== this.selected) {
				this.moveTo(target.index);
				this.focus = "list";
			} else if ((event.clickCount ?? 1) >= 2 || this.focus === "list") {
				this.focus = "choices";
				this.choice = this.current()?.recommended ?? 0;
			}
		} else if (target.kind === "choice") {
			this.pick(target.index);
			return { handled: true };
		} else if (target.kind === "workstream") this.workSelected = target.index;
		else this.todaySelected = target.index;
		this.invalidate();
		return { handled: true };
	}

	/**
	 * The keys that fit, in the order given (most used first). When some do
	 * not fit, the line ends with `? keys`, and `?` shows them all, wrapped.
	 */
	private hints(parts: string[], width: number): string[] {
		const sep = " · ";
		if (this.showKeys) {
			// Break between keys, never inside one.
			const rows: string[] = [];
			// The toggle shows both ways: `?` again folds them back.
			for (const part of [...parts, "? fewer"]) {
				const last = rows.at(-1);
				if (last !== undefined && visibleWidth(`${last}${sep}${part}`) <= width - 2)
					rows[rows.length - 1] = `${last}${sep}${part}`;
				else rows.push(part);
			}
			return rows.map((row) => ` ${this.theme.fg("dim", row)}`);
		}
		const more = "? keys";
		const fits = (text: string) => visibleWidth(text) <= width - 2;
		if (fits(parts.join(sep))) return [` ${this.theme.fg("dim", parts.join(sep))}`];
		const shown: string[] = [];
		for (const part of parts) {
			if (!fits([...shown, part, more].join(sep))) break;
			shown.push(part);
		}
		return [` ${this.theme.fg("dim", [...shown, more].join(sep))}`];
	}

	private renderDecisions(width: number): string[] {
		const { decisions } = this.snapshot;
		const t = this.theme;
		const titleParts = this.snapshot.title.replace(/^Desk: /, "").split(" · ");
		const title = titleParts
			.map((p) => (p.endsWith("overdue") ? t.fg("error", p) : t.fg("warning", p)))
			.join(t.fg("dim", " · "));
		if (decisions.length === 0) {
			const text = this.snapshot.empty ?? "Nothing to decide.";
			return [
				...this.head(width, t.fg("success", "clear")),
				// Every wrapped line keeps the one-column margin.
				...wrapTextWithAnsi(text, Math.max(10, width - 1)).map((l) => ` ${l}`),
				"",
				...this.undoBar(),
				...this.hints(
					[
						...(this.fromWorkstream !== undefined ? [this.backHint(this.fromWorkstream)] : []),
						...(this.snapshot.undo ? ["u undo"] : []),
						"tab today",
						...(this.fromWorkstream !== undefined ? [] : ["esc close"]),
					],
					width,
				),
			];
		}
		const lines = this.head(width, title);
		const start = Math.min(
			Math.max(0, this.selected - Math.floor(LIST_ROWS / 2)),
			Math.max(0, decisions.length - LIST_ROWS),
		);
		if (start > 0) lines.push(t.fg("dim", `   ↑ ${start} more`));
		for (let i = start; i < Math.min(decisions.length, start + LIST_ROWS); i++) {
			this.targets.set(lines.length, { kind: "row", index: i });
			lines.push(this.row(decisions[i], i === this.selected, width));
		}
		const below = decisions.length - (start + LIST_ROWS);
		if (below > 0) lines.push(t.fg("dim", `   ↓ ${below} more`));
		lines.push(this.rule(width));
		const detailAt = lines.length;
		const detail = this.detail(width);
		for (const [at, index] of this.choiceLines) this.targets.set(detailAt + at, { kind: "choice", index });
		lines.push(...detail);
		lines.push(this.rule(width));
		lines.push(...this.undoBar());
		// Only the keys that do something for the selected decision.
		const d = this.current();
		const count = Math.min(d?.options.length ?? 0, 9);
		const answer = count === 0 ? [] : [count === 1 ? "1 answer" : `1-${count} answer`];
		const keys =
			this.focus === "choices"
				? // Among the choices is where one is unsure: the other ways out are named too.
					[...answer, "↑↓ choose", "enter pick", "t type", ...(d?.canAskBack ? ["c ask back"] : []), "esc back"]
				: [
						// First when jumped here: a cut hint line must still say the way back.
						...(this.fromWorkstream !== undefined ? [this.backHint(this.fromWorkstream)] : []),
						...answer,
						...(this.snapshot.undo ? ["u undo"] : []),
						...(decisions.length > 1 ? ["↑↓ decision"] : []),
						"enter choices",
						"t type",
						...(d?.canAskBack ? ["c ask back"] : []),
						d?.snoozed ? "s wake" : "s/S snooze 1h/tomorrow",
						"w withdraw",
						// `e` does something only when the context is longer than its rows.
						...(this.contextFolds ? [`e ${this.expanded ? "less" : "context"}`] : []),
						"tab today",
						...(this.fromWorkstream !== undefined ? [] : ["esc close"]),
					];
		lines.push(...this.hints(keys, width));
		return lines;
	}

	/** The last answer the user can still take back, with the seconds left. */
	private undoBar(): string[] {
		const undo = this.snapshot.undo;
		if (!undo) return [];
		const t = this.theme;
		return [
			` ${t.fg("success", "✓")} ${undo.text}  ${t.fg("accent", "u")} ${t.fg("dim", `undo (${undo.secondsLeft}s)`)}`,
		];
	}

	private renderToday(width: number): string[] {
		const t = this.theme;
		const { today } = this.snapshot;
		const withdrawn = today.filter((r) => r.withdrawn).length;
		const decided = today.length - withdrawn;
		const done = withdrawn > 0 ? `${decided} decided, ${withdrawn} withdrawn today` : `${decided} decided today`;
		// What still waits leads, as on the other tabs: Today must not read as all clear.
		const waiting = this.snapshot.decisions.filter((x) => !x.snoozed).length;
		const summary = waiting > 0 ? `${waiting} to decide · ${done}` : done;
		const lines = this.head(width, t.fg("muted", summary));
		if (today.length === 0) lines.push(` ${t.fg("muted", "Nothing decided yet today.")}`);
		const start = Math.min(
			Math.max(0, this.todaySelected - Math.floor(LIST_ROWS / 2)),
			Math.max(0, today.length - LIST_ROWS),
		);
		if (start > 0) lines.push(t.fg("dim", `   ↑ ${start} more`));
		for (let i = start; i < Math.min(today.length, start + LIST_ROWS); i++) {
			const r = today[i];
			const selected = i === this.todaySelected;
			const marker = selected ? t.fg("accent", "▸") : " ";
			const undo = r.undoable ? `  ${t.fg("accent", "u")} ${t.fg("dim", "undo")}` : "";
			const tail = ` ${t.fg(r.withdrawn ? "warning" : "success", r.outcome)}  ${t.fg("muted", r.meta)}${undo}`;
			// The question gives way first, so the answer and when stay on screen.
			const title = truncateToWidth(r.title, Math.max(10, width - visibleWidth(tail) - 4), "…");
			const line = truncateToWidth(` ${marker} ${title}${tail}`, width, "…", selected);
			this.targets.set(lines.length, { kind: "today", index: i });
			lines.push(selected ? t.bg("selectedBg", line) : line);
		}
		const below = today.length - (start + LIST_ROWS);
		if (below > 0) lines.push(t.fg("dim", `   ↓ ${below} more`));
		lines.push(this.rule(width));
		const keys = [
			...(this.todayCurrent()?.undoable ? ["u undo"] : []),
			...(today.length > 1 ? ["↑↓ move"] : []),
			"tab workstreams",
			"esc close",
		];
		lines.push(...this.hints(keys, width));
		return lines;
	}

	private row(d: BoardDecision, selected: boolean, width: number): string {
		const t = this.theme;
		const marker = selected ? t.fg("accent", "▸") : " ";
		const meta = d.snoozed
			? t.fg("dim", `${d.meta} · ${d.snoozed}`)
			: d.overdue
				? `${t.fg("muted", `${d.meta} ·`)} ${t.fg("error", "overdue")}`
				: d.blocking
					? `${t.fg("muted", `${d.meta} ·`)} ${t.fg("warning", BLOCKING_TEXT[d.blocking])}`
					: t.fg("muted", d.meta);
		const metaWidth = visibleWidth(meta);
		const titleWidth = Math.max(10, width - metaWidth - 6);
		const title = truncateToWidth(d.title, titleWidth, "…", true);
		const shown = d.snoozed ? t.fg("dim", title) : selected ? t.bold(title) : title;
		const line = ` ${marker} ${shown}  ${meta}`;
		return selected ? t.bg("selectedBg", truncateToWidth(line, width, "…", true)) : line;
	}

	private detail(width: number): string[] {
		const d = this.current();
		if (!d) return [];
		const t = this.theme;
		const inner = Math.max(10, width - 2);
		this.contextFolds = false;
		const lines = [...wrapTextWithAnsi(d.header, inner).map((l) => ` ${t.fg("muted", l)}`), ""];
		for (const line of wrapTextWithAnsi(d.question, inner)) lines.push(` ${t.bold(line)}`);
		if (d.context) {
			const wrapped = wrapTextWithAnsi(d.context, inner);
			this.contextFolds = wrapped.length > CONTEXT_ROWS;
			const shown = this.expanded ? wrapped : wrapped.slice(0, CONTEXT_ROWS);
			lines.push("");
			for (const line of shown) lines.push(` ${t.fg("text", line)}`);
			if (!this.expanded && wrapped.length > CONTEXT_ROWS) {
				lines.push(t.fg("dim", ` … ${wrapped.length - CONTEXT_ROWS} more lines (e to show)`));
			}
		}
		if (d.askedBack) {
			lines.push("");
			for (const line of wrapTextWithAnsi(d.askedBack, inner)) lines.push(` ${t.fg("accent", line)}`);
		}
		if (d.goneNote) lines.push("", ` ${t.fg("warning", d.goneNote)}`);
		if (d.snoozed)
			lines.push(
				"",
				` ${t.fg("dim", `${d.snoozed[0]?.toUpperCase()}${d.snoozed.slice(1)}: out of the footer. s wakes it now.`)}`,
			);
		lines.push("");
		const choices = this.choices();
		this.choiceLines = new Map();
		choices.forEach((label, i) => {
			this.choiceLines.set(lines.length, i);
			const key = i < d.options.length ? (i < 9 ? String(i + 1) : " ") : label === TYPE_CHOICE ? "t" : "w";
			const active = this.focus === "choices" && i === this.choice;
			const pick = i === d.recommended ? `  ${t.fg("success", "★ recommended")}` : "";
			const text = `${active ? t.fg("accent", "▸") : " "} ${t.fg(active ? "accent" : "dim", key)}  ${label}${pick}`;
			lines.push(active ? t.bg("selectedBg", truncateToWidth(` ${text}`, width, "…", true)) : ` ${text}`);
		});
		return lines;
	}

	private renderOverview(width: number): string[] {
		const t = this.theme;
		const text = this.snapshot.overview.split("\n");
		const lines = this.head(width, t.fg("muted", text[0]?.replace(/^Desk: /, "") ?? ""));
		// The sessions part of the overview text, then the workstreams as rows to act on.
		const end = text.indexOf("Workstreams:");
		for (const raw of text.slice(1, end < 0 ? undefined : end)) {
			// This session's row first: it starts with `* ` and may end in `:` too.
			if (/^\* /.test(raw)) lines.push(` ${t.fg("text", raw)}`);
			// Section titles: `Sessions:`, `Since you wrapped up (…):`, `In the last day:`.
			else if (/^\S.*:$/.test(raw)) lines.push(` ${t.fg("accent", raw)}`);
			else lines.push(` ${t.fg("muted", raw)}`);
		}
		lines.push(` ${t.fg("accent", "Workstreams:")}`);
		const rows = this.snapshot.workstreams;
		if (rows.length === 0) lines.push(` ${t.fg("muted", "  none open: ask an agent to track its work on the desk")}`);
		const start = Math.min(
			Math.max(0, this.workSelected - Math.floor(LIST_ROWS / 2)),
			Math.max(0, rows.length - LIST_ROWS),
		);
		if (start > 0) lines.push(t.fg("dim", `   ↑ ${start} more`));
		for (let i = start; i < Math.min(rows.length, start + LIST_ROWS); i++) {
			const w = rows[i];
			const selected = i === this.workSelected;
			const marker = selected ? t.fg("accent", "▸") : " ";
			const color =
				w.status === "blocked" ? "warning" : w.stalled ? "dim" : w.status === "active" ? "text" : "muted";
			const status = t.fg(w.status === "blocked" ? "warning" : "muted", w.status.padEnd(7));
			// The selected row wraps (at most SELECTED_ROW_LINES), so a long one shows all its facts.
			const head = ` ${marker} ${status} `;
			const indent = visibleWidth(head);
			const parts = selected ? wrapTextWithAnsi(w.line, Math.max(10, width - indent)) : [w.line];
			const shown = parts.slice(0, SELECTED_ROW_LINES);
			shown.forEach((part, k) => {
				const text = k === shown.length - 1 && parts.length > shown.length ? `${part}…` : part;
				const line = truncateToWidth(
					`${k === 0 ? head : " ".repeat(indent)}${t.fg(color, text)}`,
					width,
					"…",
					selected,
				);
				this.targets.set(lines.length, { kind: "workstream", index: i });
				lines.push(selected ? t.bg("selectedBg", line) : line);
			});
		}
		const below = rows.length - (start + LIST_ROWS);
		if (below > 0) lines.push(t.fg("dim", `   ↓ ${below} more`));
		const w = this.workCurrent();
		const keys = w
			? [
					...(w.decisionIds.length > 0 ? ["enter its decisions"] : []),
					...(rows.length > 1 ? ["↑↓ workstream"] : []),
					...(w.canAsk ? ["c ask its session"] : w.asked ? ["c take back question"] : []),
					...(w.status === "done" ? ["d reopen"] : ["n next", "b blocked on", "d done"]),
					"tab decisions",
					"shift+tab today",
					"esc close",
				]
			: ["tab decisions", "shift+tab today", "esc close"];
		lines.push(this.rule(width), ...this.hints(keys, width));
		return lines;
	}
}
