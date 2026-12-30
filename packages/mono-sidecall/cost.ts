/**
 * cost — the spend of a session after a cutoff, from the session entries.
 * `mono-goal` adds it for a goal, and `mono-loop` for a loop.
 *
 * Pi's footer and `/session` add cost over `getEntries()` (all branches). This
 * module adds the same four sources: an assistant message's `usage`, a
 * `toolResult` message's `usage`, a `usage` entry, and the `usage` of a
 * `compaction` or `branch_summary` entry. It never adds `details.usage` or
 * `details.cost`: they copy a `usage` entry, so they would count one cost two times.
 */

/** The `usage.cost.total` of `holder`, or 0 when it is missing or not a number of 0 or more. */
function costOf(holder: unknown): number {
	const usage = (holder as { usage?: { cost?: { total?: unknown } } } | undefined)?.usage;
	const total = usage?.cost?.total;
	return typeof total === "number" && Number.isFinite(total) && total > 0 ? total : 0;
}

/** The cost of one session entry from the four sources; 0 for any other entry. */
export function entryCost(entry: unknown): number {
	const record = entry as { type?: unknown; message?: { role?: unknown } } | undefined;
	switch (record?.type) {
		case "message": {
			const role = record.message?.role;
			return role === "assistant" || role === "toolResult" ? costOf(record.message) : 0;
		}
		case "usage":
		case "compaction":
		case "branch_summary":
			return costOf(record);
		default:
			return 0;
	}
}

export interface CostSince {
	/** The cost of the entries after the cutoff, in US dollars. */
	cost: number;
	/** The newest entry time read, as an ISO time; absent when no entry is after the cutoff. */
	newest?: string;
}

/**
 * The cost of the entries whose `timestamp` is after `after` (an ISO time).
 * The next cutoff is `newest`, the time of the newest entry read, not the
 * clock: an entry with the same time as the cutoff is never added two times.
 * An entry without a readable time is not added.
 */
export function costSince(entries: readonly unknown[], after: string): CostSince {
	const cutoff = Date.parse(after);
	const from = Number.isFinite(cutoff) ? cutoff : Number.NEGATIVE_INFINITY;
	let cost = 0;
	let newest: number | undefined;
	for (const entry of entries) {
		const stamp = (entry as { timestamp?: unknown } | undefined)?.timestamp;
		const at = typeof stamp === "string" ? Date.parse(stamp) : Number.NaN;
		if (!Number.isFinite(at) || at <= from) continue;
		cost += entryCost(entry);
		if (newest === undefined || at > newest) newest = at;
	}
	return newest === undefined ? { cost } : { cost, newest: new Date(newest).toISOString() };
}
