/**
 * `/memory` — the shared working memory from inside Pi.
 *
 * - `/memory` lists up to `DEFAULT_LIMIT` unexpired entries newest first. Choose
 *   one to see its text, tags, workstream and expiry, show the full text when
 *   the dialog cuts it, or delete it after confirming.
 * - `/memory clear` confirms and deletes every saved entry.
 *
 * The user may delete an entry from any source through the store's user
 * capability (`forUser()`); the agent-facing `memory` tool receives the agent
 * capability, which has no unrestricted delete. Every displayed string passes
 * through `clean()` and session ids are never shown, as in the tool.
 */

import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { clean, DEFAULT_LIMIT, type MemoryEntry, MemoryError, type MemoryUserStore } from "@hs1n/mono-memory-store";
import { getMemory, type MemoryView, toMemoryView } from "./memory.js";

export const COMMAND_NAME = "memory";
export const USAGE = "usage: /memory, /memory clear";
export const CLEAR_ARG = "clear";
export const DELETE_LABEL = "Delete";
export const BACK_LABEL = "Back";
export const FULL_TEXT_LABEL = "Show the full text";

const LABEL_TEXT_MAX = 70;
const DETAIL_TEXT_MAX = 600;
const CONFIRM_TEXT_MAX = 300;

function errorText(e: unknown): string {
	return e instanceof Error ? e.message : String(e);
}

function cut(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** How long ago `iso` was, in the largest whole unit: `5m`, `3h`, `2d`. */
export function age(iso: string, now: Date): string {
	const minutes = Math.max(0, Math.floor((now.getTime() - Date.parse(iso)) / 60_000));
	if (Number.isNaN(minutes)) return "?";
	if (minutes < 60) return `${minutes}m`;
	if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`;
	return `${Math.floor(minutes / (24 * 60))}d`;
}

/** One list entry: id, kind, cleaned text cut to 70 characters and described source. */
export function entryLabel(view: MemoryView): string {
	return `#${view.id} [${view.kind}] ${cut(clean(view.text), LABEL_TEXT_MAX)} (${clean(view.source)})`;
}

/** The dialog title for one entry; the first line holds no entry text. */
export function entryDetailTitle(view: MemoryView, now: Date): string {
	const meta: string[] = [];
	if (view.tags.length > 0) meta.push(`tags: ${view.tags.map(clean).join(", ")}`);
	if (view.workstream) meta.push(`workstream: ${clean(view.workstream)}`);
	meta.push(`expires: ${clean(view.expiresAt)}`);
	return [
		`Entry #${view.id} · ${clean(view.kind)} · from ${clean(view.source)} · ${age(view.createdAt, now)} ago`,
		"",
		cut(clean(view.text), DETAIL_TEXT_MAX),
		"",
		meta.join(" · "),
	].join("\n");
}

function detailOptions(view: MemoryView): string[] {
	const options: string[] = [];
	if (view.text.length > DETAIL_TEXT_MAX) options.push(FULL_TEXT_LABEL);
	options.push(DELETE_LABEL, BACK_LABEL);
	return options;
}

/** One entry: open its detail, show all of it, delete it after confirming, or go back. */
export async function showEntry(
	ctx: ExtensionCommandContext,
	memory: MemoryUserStore,
	id: number,
	sessionId: string,
): Promise<void> {
	for (;;) {
		let entry: MemoryEntry;
		try {
			entry = memory.getEntry(id);
		} catch (e) {
			if (!(e instanceof MemoryError)) throw e;
			ctx.ui.notify(`Memory entry #${id} is no longer available: ${clean(e.message)}.`, "warning");
			return;
		}
		const view = toMemoryView(entry, sessionId);
		const choice = await ctx.ui.select(entryDetailTitle(view, memory.now()), detailOptions(view));
		if (choice === undefined || choice === BACK_LABEL) return;
		if (choice === FULL_TEXT_LABEL) {
			ctx.ui.notify(`Entry #${id}: ${clean(view.text)}`, "info");
			continue;
		}
		if (choice !== DELETE_LABEL) return;
		const ok = await ctx.ui.confirm(
			`Delete entry #${id}?`,
			`This removes the entry saved by ${clean(view.source)}.\n\n${cut(clean(view.text), CONFIRM_TEXT_MAX)}`,
		);
		if (!ok) continue;
		try {
			memory.deleteEntry(id);
		} catch (e) {
			if (!(e instanceof MemoryError)) throw e;
			ctx.ui.notify(`Entry #${id} was not deleted: ${clean(e.message)}.`, "warning");
			return;
		}
		ctx.ui.notify(`Deleted memory entry #${id}.`, "info");
		return;
	}
}

/** `/memory`: list unexpired entries newest first, then open one or go back. */
export async function listMemories(ctx: ExtensionCommandContext): Promise<void> {
	const memory = (await getMemory()).forUser();
	const sessionId = ctx.sessionManager.getSessionId() ?? "";
	for (;;) {
		const entries = memory.listEntries({ limit: DEFAULT_LIMIT });
		if (entries.length === 0) {
			ctx.ui.notify("No memory entries.", "info");
			return;
		}
		const views = entries.map((entry) => toMemoryView(entry, sessionId));
		const labels = views.map(entryLabel);
		const title =
			views.length === DEFAULT_LIMIT ? `Memory: newest ${DEFAULT_LIMIT} entries` : `Memory: ${views.length} entries`;
		const choice = await ctx.ui.select(title, labels);
		if (choice === undefined) return;
		const index = labels.indexOf(choice);
		if (index < 0) return;
		await showEntry(ctx, memory, views[index].id, sessionId);
	}
}

/** `/memory clear`: confirm, then delete every entry and report the count. */
export async function clearMemories(ctx: ExtensionCommandContext): Promise<void> {
	const memory = (await getMemory()).forUser();
	const ok = await ctx.ui.confirm(
		"Clear all memory entries?",
		"Delete every saved memory entry, including entries saved by other sessions.",
	);
	if (!ok) return;
	const count = memory.clear();
	ctx.ui.notify(count > 0 ? `Cleared ${count} memory entries.` : "No memory entries to clear.", "info");
}

export function registerMemoryCommand(pi: ExtensionAPI): void {
	pi.registerCommand(COMMAND_NAME, {
		description:
			"`/memory` lists shared memory entries and deletes one; `/memory clear` deletes every entry after confirming",
		getArgumentCompletions: (prefix) => {
			const items = [
				{
					value: CLEAR_ARG,
					label: CLEAR_ARG,
					description: "Delete every saved memory entry, as `/memory clear`",
				},
			].filter((i) => i.value.startsWith(prefix.trim()));
			return items.length > 0 ? items : null;
		},
		handler: async (args, ctx) => {
			if (!ctx.hasUI) return;
			const words = args.trim().split(/\s+/).filter(Boolean);
			try {
				if (words.length === 0) await listMemories(ctx);
				else if (words[0] === CLEAR_ARG && words.length === 1) await clearMemories(ctx);
				else ctx.ui.notify(USAGE, "warning");
			} catch (e) {
				ctx.ui.notify(`memory: ${clean(errorText(e))}`, "error");
			}
		},
	});
}
