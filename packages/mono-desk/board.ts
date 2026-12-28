/**
 * The `/desk` board: one screen for the whole desk in the TUI. The list of
 * open decisions sits on top, the selected one below it with its context and
 * its choices, and Tab switches to the workstreams and sessions. A number key
 * answers with that option; Enter opens the choices of the selected decision.
 *
 * The board only lays out and colours: every string comes from render.ts,
 * already clean. It never writes the desk. It ends with a `BoardAction`, and
 * command.ts records it and mounts the board again.
 */

import { matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { BoardDecision, BoardSnapshot } from "./render.js";

/** What the user chose; `close` also for Escape. */
export type BoardAction =
	| { kind: "answer"; id: number; option: number }
	| { kind: "type"; id: number }
	| { kind: "withdraw"; id: number }
	| { kind: "close"; id?: number };

export type BoardView = "decisions" | "overview";

/** The parts of Pi's theme the board uses. */
export interface BoardTheme {
	fg(
		color: "accent" | "warning" | "error" | "dim" | "muted" | "text" | "borderMuted" | "success",
		text: string,
	): string;
	bg(color: "selectedBg", text: string): string;
	bold(text: string): string;
}

export interface BoardOptions {
	/** Keep this decision selected when the board opens again. */
	selectedId?: number;
	view?: BoardView;
}

/** At most this many list rows; the window follows the selection. */
const LIST_ROWS = 8;
/** Context lines shown before `e` expands it. */
const CONTEXT_ROWS = 4;
/** The fixed choices after a decision's own options. */
const TYPE_CHOICE = "Type an answer";
const WITHDRAW_CHOICE = "Withdraw";

export class DeskBoard {
	private snapshot: BoardSnapshot;
	private selected = 0;
	private view: BoardView;
	/** "list": arrows move between decisions; "choices": between the selected one's choices. */
	private focus: "list" | "choices" = "list";
	private choice = 0;
	private expanded = false;
	/** `?` lists every key, for a screen too narrow for the hint line. */
	private showKeys = false;
	private cache?: { width: number; lines: string[] };

	constructor(
		snapshot: BoardSnapshot,
		private readonly theme: BoardTheme,
		private readonly done: (action: BoardAction) => void,
		options: BoardOptions = {},
	) {
		this.snapshot = snapshot;
		this.view = options.view ?? "decisions";
		const index = snapshot.decisions.findIndex((d) => d.id === options.selectedId);
		this.selected = Math.max(index, 0);
	}

	/** New desk data (another process wrote): keep the selection on the same decision. */
	update(snapshot: BoardSnapshot): void {
		const id = this.current()?.id;
		this.snapshot = snapshot;
		const index = snapshot.decisions.findIndex((d) => d.id === id);
		if (index >= 0) this.selected = index;
		else {
			this.selected = Math.min(this.selected, Math.max(0, snapshot.decisions.length - 1));
			this.focus = "list";
			this.expanded = false;
		}
		this.choice = Math.min(this.choice, Math.max(0, this.choices().length - 1));
		this.invalidate();
	}

	invalidate(): void {
		this.cache = undefined;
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
		const d = this.current();
		if (matchesKey(data, "escape")) {
			if (this.focus === "choices") this.focus = "list";
			else {
				this.done({ kind: "close", id: d?.id });
				return;
			}
		} else if (data === "q" && this.focus === "list") {
			this.done({ kind: "close", id: d?.id });
			return;
		} else if (data === "?") {
			this.showKeys = !this.showKeys;
		} else if (matchesKey(data, "tab") || matchesKey(data, "shift+tab")) {
			this.view = this.view === "decisions" ? "overview" : "decisions";
			this.focus = "list";
		} else if (this.view === "overview") {
			return;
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
		} else if (data === "e" && d.context) {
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
			this.choice = 0;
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
		const lines = this.view === "overview" ? this.renderOverview(width) : this.renderDecisions(width);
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
		return `${tab("Decisions", this.view === "decisions")} ${tab("Workstreams", this.view === "overview")}`;
	}

	private head(width: number, title: string): string[] {
		const left = ` ${this.theme.fg("accent", this.theme.bold("Desk"))}  ${title}`;
		const right = this.tabs();
		const gap = Math.max(1, width - visibleWidth(left) - visibleWidth(right) - 1);
		return [`${left}${" ".repeat(gap)}${right}`, this.rule(width)];
	}

	/**
	 * The keys that fit, in the order given (most used first). When some do
	 * not fit, the line ends with `? keys`, and `?` shows them all, wrapped.
	 */
	private hints(parts: string[], width: number): string[] {
		const sep = " · ";
		if (this.showKeys)
			return wrapTextWithAnsi(parts.join(sep), Math.max(10, width - 2)).map((l) => ` ${this.theme.fg("dim", l)}`);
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
				...wrapTextWithAnsi(` ${text}`, width),
				"",
				...this.hints(["tab workstreams", "esc close"], width),
			];
		}
		const lines = this.head(width, title);
		const start = Math.min(
			Math.max(0, this.selected - Math.floor(LIST_ROWS / 2)),
			Math.max(0, decisions.length - LIST_ROWS),
		);
		if (start > 0) lines.push(t.fg("dim", `   ↑ ${start} more`));
		for (let i = start; i < Math.min(decisions.length, start + LIST_ROWS); i++) {
			lines.push(this.row(decisions[i], i === this.selected, width));
		}
		const below = decisions.length - (start + LIST_ROWS);
		if (below > 0) lines.push(t.fg("dim", `   ↓ ${below} more`));
		lines.push(this.rule(width));
		lines.push(...this.detail(width));
		lines.push(this.rule(width));
		const keys =
			this.focus === "choices"
				? ["1-9 answer", "↑↓ choose", "enter pick", "esc back"]
				: [
						"1-9 answer",
						"↑↓ decision",
						"enter choices",
						"t type",
						"w withdraw",
						"e context",
						"tab workstreams",
						"esc close",
					];
		lines.push(...this.hints(keys, width));
		return lines;
	}

	private row(d: BoardDecision, selected: boolean, width: number): string {
		const t = this.theme;
		const marker = selected ? t.fg("accent", "▸") : " ";
		const meta = d.overdue ? `${t.fg("muted", `${d.meta} ·`)} ${t.fg("error", "overdue")}` : t.fg("muted", d.meta);
		const metaWidth = visibleWidth(meta);
		const titleWidth = Math.max(10, width - metaWidth - 6);
		const title = truncateToWidth(d.title, titleWidth, "…", true);
		const line = ` ${marker} ${selected ? t.bold(title) : title}  ${meta}`;
		return selected ? t.bg("selectedBg", truncateToWidth(line, width, "…", true)) : line;
	}

	private detail(width: number): string[] {
		const d = this.current();
		if (!d) return [];
		const t = this.theme;
		const inner = Math.max(10, width - 2);
		const lines = [...wrapTextWithAnsi(d.header, inner).map((l) => ` ${t.fg("muted", l)}`), ""];
		for (const line of wrapTextWithAnsi(d.question, inner)) lines.push(` ${t.bold(line)}`);
		if (d.context) {
			const wrapped = wrapTextWithAnsi(d.context, inner);
			const shown = this.expanded ? wrapped : wrapped.slice(0, CONTEXT_ROWS);
			lines.push("");
			for (const line of shown) lines.push(` ${t.fg("text", line)}`);
			if (!this.expanded && wrapped.length > CONTEXT_ROWS) {
				lines.push(t.fg("dim", ` … ${wrapped.length - CONTEXT_ROWS} more lines (e to show)`));
			}
		}
		if (d.goneNote) lines.push("", ` ${t.fg("warning", d.goneNote)}`);
		lines.push("");
		const choices = this.choices();
		choices.forEach((label, i) => {
			const key = i < d.options.length ? (i < 9 ? String(i + 1) : " ") : label === TYPE_CHOICE ? "t" : "w";
			const active = this.focus === "choices" && i === this.choice;
			const text = `${active ? t.fg("accent", "▸") : " "} ${t.fg(active ? "accent" : "dim", key)}  ${label}`;
			lines.push(active ? t.bg("selectedBg", truncateToWidth(` ${text}`, width, "…", true)) : ` ${text}`);
		});
		return lines;
	}

	private renderOverview(width: number): string[] {
		const t = this.theme;
		const body = this.snapshot.overview.split("\n").slice(1); // the first line repeats the title
		const lines = this.head(
			width,
			t.fg("muted", this.snapshot.overview.split("\n")[0]?.replace(/^Desk: /, "") ?? ""),
		);
		for (const raw of body) {
			if (raw === "Sessions:" || raw === "Workstreams:") lines.push(` ${t.fg("accent", raw)}`);
			else if (/^\s+blocked\b/.test(raw)) lines.push(` ${t.fg("warning", raw)}`);
			else if (/^\* /.test(raw)) lines.push(` ${t.fg("text", raw)}`);
			else lines.push(` ${t.fg("muted", raw)}`);
		}
		lines.push(this.rule(width), ...this.hints(["tab decisions", "esc close"], width));
		return lines;
	}
}
