/**
 * subagents-overlay — the `/subagents` command: a floating overlay with the
 * live status of this session's `Agent` dispatches and the tail of the selected
 * child's transcript.
 *
 * A dispatch store keeps the latest `AgentToolDetails` of each call, so the
 * overlay still works after the overview widget clears (five seconds after the
 * batch ends, or at `agent_end`). The overlay refreshes once a second, re-reads
 * the transcript JSONL file of the selected dispatch at each refresh, and
 * closes on the select-cancel key or `done()`. Everything is best effort and
 * never throws.
 */

import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import type { ExtensionCommandContext, Theme } from "@earendil-works/pi-coding-agent";
import { type Component, type TUI, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { AgentPhase, AgentToolDetails } from "./details.js";
import { formatCall, formatCost, formatDuration, formatTokens, PHASE_STYLE } from "./render.js";
import { clipText, oneLine, summarizeToolCall } from "./tool-summary.js";

/** The slash command that opens the overlay. */
export const SUBAGENTS_COMMAND = "subagents";

/** The overlay refresh interval, in ms. */
export const SUBAGENTS_REFRESH_MS = 1000;

/** The most dispatches the store keeps before it drops the oldest final one. */
export const SUBAGENTS_MAX_DISPATCHES = 50;

/** The most bytes read from the end of a transcript file. */
export const TRANSCRIPT_TAIL_BYTES = 64 * 1024;

/** The most transcript lines the overlay shows by default. */
export const TRANSCRIPT_TAIL_LINES = 12;

const TRANSCRIPT_EVENT_MAX_CHARS = 200;
const LIST_ROWS = 5;
const RECENT_CALL_LINES = 2;
const DEFAULT_TERMINAL_ROWS = 30;

const FINAL_PHASES: ReadonlySet<AgentPhase> = new Set(["done", "error", "aborted"]);
const OVERLAY_PHASES: readonly AgentPhase[] = ["running", "queued", "done", "error", "aborted"];

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function hasOwn(value: object, key: PropertyKey): boolean {
	return Object.hasOwn(value, key);
}

/** One dispatch of this session, as the overlay sees it. */
export interface DispatchRecord {
	id: string;
	details: AgentToolDetails;
	/** When the first update for this id arrived, in ms. */
	startedAt: number;
	/** When the last update for this id arrived, in ms. */
	updatedAt: number;
	/** When the dispatch got a final phase, in ms. */
	endedAt?: number;
}

export interface DispatchStore {
	/** Fold a progress update or final result into the record of `id`. */
	record(id: string, details: Partial<AgentToolDetails> | undefined, now?: number): void;
	/** True when this session has a record for `id`. */
	has(id: string): boolean;
	/** The records, in the order of their first update. */
	entries(): DispatchRecord[];
	/** Forget every dispatch (a new session). */
	clear(): void;
}

/** The latest details of each dispatch of this session. */
export function createDispatchStore(clock: () => number = Date.now): DispatchStore {
	const records = new Map<string, DispatchRecord>();

	return {
		record(id, details, now = clock()) {
			const incoming: Partial<AgentToolDetails> = isRecord(details) ? details : {};
			const previous = records.get(id);
			const previousDetails = previous?.details;
			const pick = <K extends keyof AgentToolDetails>(
				key: K,
				fallback: AgentToolDetails[K],
			): AgentToolDetails[K] => {
				if (hasOwn(incoming, key)) return incoming[key] as AgentToolDetails[K];
				if (previousDetails && hasOwn(previousDetails, key)) return previousDetails[key];
				return fallback;
			};
			const phase = pick("phase", "running");
			const recentCalls = pick("recentCalls", undefined) as string[] | undefined;
			const next: AgentToolDetails = {
				profile: pick("profile", "scout"),
				description: pick("description", ""),
				phase,
				toolCalls: pick("toolCalls", 0),
				recentTools: [...pick("recentTools", [])],
				...(recentCalls ? { recentCalls: [...recentCalls] } : {}),
				tokens: { ...pick("tokens", { input: 0, output: 0, total: 0 }) },
				cost: pick("cost", 0),
				durationMs: pick("durationMs", 0),
			};
			for (const key of ["model", "stopReason", "queuePosition", "error", "transcriptPath"] as const) {
				const value = pick(key, undefined);
				if (value !== undefined) (next as unknown as Record<string, unknown>)[key] = value;
			}
			const endedAt = FINAL_PHASES.has(phase) ? (previous?.endedAt ?? now) : undefined;
			if (!previous && records.size >= SUBAGENTS_MAX_DISPATCHES) {
				const victim = [...records.values()].find((r) => r.endedAt !== undefined) ?? records.values().next().value;
				if (victim) records.delete(victim.id);
			}
			const record: DispatchRecord = {
				id,
				details: next,
				startedAt: previous?.startedAt ?? now,
				updatedAt: now,
			};
			if (endedAt !== undefined) record.endedAt = endedAt;
			records.set(id, record);
		},
		entries() {
			return [...records.values()];
		},
		has(id) {
			return records.has(id);
		},
		clear() {
			records.clear();
		},
	};
}

function contentBlocks(value: unknown): unknown[] {
	return Array.isArray(value) ? value : [];
}

function firstText(value: unknown): string | undefined {
	if (typeof value === "string") return oneLine(value) || undefined;
	for (const block of contentBlocks(value)) {
		if (!isRecord(block)) continue;
		if (block.type === "text" && typeof block.text === "string") {
			const line = oneLine(block.text);
			if (line) return line;
		}
	}
	return undefined;
}

function assistantLines(content: unknown, out: string[]): void {
	for (const block of contentBlocks(content)) {
		if (!isRecord(block)) continue;
		if (block.type === "toolCall") {
			const name = str(block.name) ?? "tool";
			out.push(clipText(`→ ${summarizeToolCall(name, block.arguments)}`, TRANSCRIPT_EVENT_MAX_CHARS));
			continue;
		}
		if (block.type !== "text" || typeof block.text !== "string") continue;
		let first = true;
		for (const raw of block.text.split(/\r?\n/)) {
			const line = oneLine(raw);
			if (!line) continue;
			out.push(clipText(`${first ? "assistant: " : "  "}${line}`, TRANSCRIPT_EVENT_MAX_CHARS));
			first = false;
		}
	}
}

function toolResultLine(message: Record<string, unknown>): string {
	const name = str(message.toolName) ?? "tool";
	const text = firstText(message.content);
	const mark = message.isError === true ? " ✗" : "";
	return clipText(`← ${name}${mark}${text ? `: ${text}` : ""}`, TRANSCRIPT_EVENT_MAX_CHARS);
}

/** Readable lines from transcript JSONL text: assistant text, tool calls, tool results, user text. */
export function transcriptEntryLines(chunk: string): string[] {
	const out: string[] = [];
	for (const raw of chunk.split(/\r?\n/)) {
		const line = raw.trim();
		if (!line) continue;
		let entry: unknown;
		try {
			entry = JSON.parse(line);
		} catch {
			continue;
		}
		if (!isRecord(entry) || entry.type !== "message") continue;
		const message = entry.message;
		if (!isRecord(message)) continue;
		if (message.role === "assistant") assistantLines(message.content, out);
		else if (message.role === "toolResult") out.push(toolResultLine(message));
		else if (message.role === "user") {
			const text = firstText(message.content);
			if (text) out.push(clipText(`user: ${text}`, TRANSCRIPT_EVENT_MAX_CHARS));
		}
	}
	return out;
}

/** The readable tail of a child transcript file, or no lines when the file is missing or empty. */
export function readTranscriptTail(
	path: string,
	maxLines: number = TRANSCRIPT_TAIL_LINES,
	maxBytes: number = TRANSCRIPT_TAIL_BYTES,
): string[] {
	if (!path || maxLines <= 0) return [];
	let fd: number | undefined;
	try {
		fd = openSync(path, "r");
		const size = fstatSync(fd).size;
		const start = Math.max(0, size - Math.max(1, maxBytes));
		const length = size - start;
		if (length <= 0) return [];
		const buffer = Buffer.alloc(length);
		let read = 0;
		while (read < length) {
			const chunkSize = readSync(fd, buffer, read, length - read, start + read);
			if (chunkSize <= 0) break;
			read += chunkSize;
		}
		let chunk = buffer.subarray(0, read).toString("utf8");
		if (start > 0) {
			const newline = chunk.indexOf("\n");
			chunk = newline < 0 ? "" : chunk.slice(newline + 1);
		}
		return transcriptEntryLines(chunk).slice(-maxLines);
	} catch {
		return [];
	} finally {
		if (fd !== undefined) {
			try {
				closeSync(fd);
			} catch {
				// best effort
			}
		}
	}
}

type OverlayKeybindings = {
	matches(data: string, keybinding: "tui.select.up" | "tui.select.down" | "tui.select.cancel"): boolean;
};

export interface SubagentsOverlayOptions {
	store: DispatchStore;
	tui: Pick<TUI, "requestRender"> & { terminal?: { rows: number } };
	theme: Theme;
	keybindings: OverlayKeybindings;
	done: (result?: undefined) => void;
	/** The dispatch id to select when the overlay opens. */
	selectedId?: string;
	now?: () => number;
	refreshMs?: number;
	readTail?: (path: string, maxLines: number) => string[];
}

export interface SubagentsOverlayComponent extends Component {
	dispose(): void;
}

type Timer = ReturnType<typeof setTimeout> | ReturnType<typeof setInterval>;

function unref(timer: Timer): Timer {
	(timer as { unref?: () => void }).unref?.();
	return timer;
}

function fit(text: string, width: number): string {
	const clipped = truncateToWidth(text, width);
	return clipped + " ".repeat(Math.max(0, width - visibleWidth(clipped)));
}

function box(lines: string[], width: number, theme: Theme): string[] {
	const inner = Math.max(10, width - 4);
	const edge = theme.fg("border", "│");
	return [
		theme.fg("border", `╭${"─".repeat(inner + 2)}╮`),
		...lines.map((line) => `${edge} ${fit(line, inner)} ${edge}`),
		theme.fg("border", `╰${"─".repeat(inner + 2)}╯`),
	];
}

function plural(n: number, word: string): string {
	return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function overviewHead(entries: readonly DispatchRecord[], theme: Theme): string {
	if (entries.length === 0) return theme.fg("dim", "● Agents: none in this session");
	const counts = OVERLAY_PHASES.map(
		(phase) => [phase, entries.filter((e) => e.details.phase === phase).length] as const,
	)
		.filter(([, n]) => n > 0)
		.map(([phase, n]) => theme.fg(PHASE_STYLE[phase].color, `${n} ${phase}`));
	const tokens = entries.reduce((sum, e) => sum + (e.details.tokens?.total ?? 0), 0);
	const cost = entries.reduce((sum, e) => sum + e.details.cost, 0);
	const totals: string[] = [];
	if (tokens > 0) totals.push(formatTokens(tokens));
	if (cost > 0) totals.push(formatCost(cost));
	const dim = (value: string) => theme.fg("dim", value);
	return `${theme.fg("accent", "● Agents:")} ${counts.join(dim(", "))}${totals.length > 0 ? dim(` · ${totals.join(" · ")}`) : ""}`;
}

/**
 * The overlay component. `render` never throws; `handleInput` moves the
 * selection or closes the overlay; `dispose` stops the refresh timer.
 */
export function createSubagentsOverlay(options: SubagentsOverlayOptions): SubagentsOverlayComponent {
	const { store, tui, theme, keybindings, done } = options;
	const now = options.now ?? Date.now;
	const refreshMs = options.refreshMs ?? SUBAGENTS_REFRESH_MS;
	const readTail = options.readTail ?? readTranscriptTail;
	const dim = (value: string) => theme.fg("dim", value);
	let selected = (() => {
		const entries = store.entries();
		if (options.selectedId) {
			const picked = entries.findIndex((e) => e.id === options.selectedId);
			if (picked >= 0) return picked;
		}
		const active = entries.findIndex((e) => !FINAL_PHASES.has(e.details.phase));
		return active >= 0 ? active : Math.max(0, entries.length - 1);
	})();
	let closed = false;
	let ticker: ReturnType<typeof setInterval> | undefined;
	const stopTicker = () => {
		if (ticker !== undefined) clearInterval(ticker);
		ticker = undefined;
	};
	const finish = () => {
		if (closed) return;
		closed = true;
		stopTicker();
		try {
			done(undefined);
		} catch {
			// best effort
		}
	};
	try {
		ticker = unref(
			setInterval(() => {
				if (closed) return;
				try {
					tui.requestRender();
				} catch {
					// best effort
				}
			}, refreshMs),
		) as ReturnType<typeof setInterval>;
	} catch {
		ticker = undefined;
	}

	const renderBody = (): string[] => {
		const entries = store.entries();
		const sel = entries.length === 0 ? 0 : Math.min(Math.max(0, selected), entries.length - 1);
		selected = sel;
		const body: string[] = [];
		const position = entries.length > 0 ? ` · ${sel + 1}/${entries.length}` : "";
		body.push(`${theme.fg("accent", "Subagents")}${dim(`${position} · ↑↓ select · Esc close`)}`);
		body.push(overviewHead(entries, theme));
		if (entries.length === 0) {
			body.push(dim("No Agent dispatches in this session."));
			return body;
		}

		const listRows = Math.min(LIST_ROWS, entries.length);
		const start = Math.max(0, Math.min(sel - Math.floor(LIST_ROWS / 2), entries.length - listRows));
		for (let i = start; i < start + listRows; i++) {
			const entry = entries[i];
			if (!entry) continue;
			const d = entry.details;
			const style = PHASE_STYLE[d.phase] ?? PHASE_STYLE.running;
			const point = i === sel ? theme.fg("accent", "▸") : dim(" ");
			const label = [
				theme.fg("accent", oneLine(d.profile)),
				d.description ? theme.fg(FINAL_PHASES.has(d.phase) ? "muted" : "text", oneLine(d.description)) : "",
			]
				.filter(Boolean)
				.join(dim(" · "));
			const elapsed = formatDuration((entry.endedAt ?? now()) - entry.startedAt);
			body.push(`${point} ${theme.fg(style.color, style.mark)} ${label} ${dim(`· ${elapsed}`)}`);
		}

		const entry = entries[sel];
		if (!entry) return body;
		const d = entry.details;
		const style = PHASE_STYLE[d.phase] ?? PHASE_STYLE.running;
		body.push(dim("─".repeat(60)));
		const head = [
			theme.fg("accent", oneLine(d.profile)),
			d.description ? theme.fg("text", oneLine(d.description)) : "",
		]
			.filter(Boolean)
			.join(dim(" · "));
		const queued = d.phase === "queued" && d.queuePosition !== undefined ? dim(` · ${d.queuePosition} ahead`) : "";
		body.push(`${theme.fg(style.color, `${style.mark} ${d.phase}`)} ${head}${queued}`);

		const stats: string[] = [];
		if (d.model) stats.push(d.model);
		if (d.stopReason) stats.push(d.stopReason);
		stats.push(plural(d.toolCalls, "tool call"));
		if ((d.tokens?.total ?? 0) > 0) stats.push(formatTokens(d.tokens.total));
		if ((d.cost ?? 0) > 0) stats.push(formatCost(d.cost));
		stats.push(formatDuration((entry.endedAt ?? now()) - entry.startedAt));
		body.push(dim(stats.join(" · ")));
		if (d.error) body.push(theme.fg("error", clipText(oneLine(d.error), TRANSCRIPT_EVENT_MAX_CHARS)));
		const calls = (d.recentCalls ?? d.recentTools ?? []).slice(-RECENT_CALL_LINES);
		for (const call of calls) body.push(formatCall(call, theme));

		const path = str(d.transcriptPath);
		body.push(dim(path ? `Transcript: ${path}` : "Transcript: (no transcript file)"));
		return body;
	};

	return {
		render(width: number): readonly string[] {
			try {
				const rows = Math.max(14, tui.terminal?.rows ?? DEFAULT_TERMINAL_ROWS);
				const budget = Math.max(8, Math.floor(rows * 0.8) - 4);
				const body = renderBody();
				const entries = store.entries();
				if (entries.length > 0 && body.length < budget) {
					const index = Math.min(Math.max(0, selected), entries.length - 1);
					const path = str(entries[index]?.details.transcriptPath);
					if (path) {
						const slots = budget - body.length;
						if (slots > 0) {
							const tail = readTail(path, slots);
							if (tail.length === 0) body.push(dim("(no messages yet)"));
							else for (const line of tail) body.push(theme.fg("toolOutput", line));
						}
					}
				}
				return box(body.slice(0, budget), width, theme);
			} catch {
				return box([theme.fg("error", "Subagents overlay failed to render.")], width, theme);
			}
		},
		handleInput(data: string): void {
			try {
				const entries = store.entries();
				if (keybindings.matches(data, "tui.select.up")) {
					if (entries.length > 0) {
						const current = Math.min(Math.max(0, selected), entries.length - 1);
						selected = (current - 1 + entries.length) % entries.length;
					}
					tui.requestRender();
					return;
				}
				if (keybindings.matches(data, "tui.select.down")) {
					if (entries.length > 0) {
						const current = Math.min(Math.max(0, selected), entries.length - 1);
						selected = (current + 1) % entries.length;
					}
					tui.requestRender();
					return;
				}
				if (keybindings.matches(data, "tui.select.cancel")) finish();
			} catch {
				// best effort
			}
		},
		invalidate(): void {
			// No cached lines: render reads the live store and transcript each call.
		},
		dispose(): void {
			closed = true;
			stopTicker();
		},
	};
}

/**
 * Open the `/subagents` overlay. It needs the interactive TUI; print, json and
 * RPC modes get an error notification instead. Never throws.
 */
export async function openSubagentsOverlay(
	ctx: Pick<ExtensionCommandContext, "mode" | "ui"> & { hasUI?: boolean },
	store: DispatchStore,
	options: { selectId?: string } = {},
): Promise<void> {
	if (ctx.mode !== "tui") {
		try {
			ctx.ui.notify(
				`/${SUBAGENTS_COMMAND}: the overlay needs the interactive TUI (not available in print, json or RPC mode).`,
				"error",
			);
		} catch {
			// best effort
		}
		return;
	}
	try {
		await ctx.ui.custom<undefined>(
			(tui, theme, keybindings, done) =>
				createSubagentsOverlay({ store, tui, theme, keybindings, done, selectedId: options.selectId }),
			{
				overlay: true,
				overlayOptions: { anchor: "center", width: "80%", maxHeight: "80%", margin: 1 },
			},
		);
	} catch (e) {
		try {
			ctx.ui.notify(`/${SUBAGENTS_COMMAND}: ${e instanceof Error ? e.message : String(e)}`, "error");
		} catch {
			// best effort
		}
	}
}
