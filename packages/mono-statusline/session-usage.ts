/**
 * Cumulative session usage, summed from the session entries the same way Pi's
 * own footer does: assistant and toolResult message usage, the `usage` entries
 * that extensions append with `pi.appendUsage`, and the usage of compaction and
 * branch-summary entries. Entries that carry no usage are skipped.
 *
 * Because the sum reads the session file's entries, a resumed session keeps its
 * total, a `/fork` or `/clone` starts from the entries it copied, and a new
 * session starts from zero.
 */

export interface SessionUsage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	totalTokens: number;
	cost: number;
}

export const EMPTY_SESSION_USAGE: SessionUsage = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: 0,
};

interface UsageLike {
	input?: unknown;
	output?: unknown;
	cacheRead?: unknown;
	cacheWrite?: unknown;
	cost?: { total?: unknown };
}

function count(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** Add one usage object to `total`. An absent or malformed usage adds zero. */
export function addUsage(total: SessionUsage, usage: unknown): void {
	if (typeof usage !== "object" || usage === null) return;
	const u = usage as UsageLike;
	const input = count(u.input);
	const output = count(u.output);
	const cacheRead = count(u.cacheRead);
	const cacheWrite = count(u.cacheWrite);
	total.input += input;
	total.output += output;
	total.cacheRead += cacheRead;
	total.cacheWrite += cacheWrite;
	total.totalTokens += input + output + cacheRead + cacheWrite;
	total.cost += count(u.cost?.total);
}

export interface SessionUsageSource {
	getEntries(): unknown[];
	getEntryCount?(): number;
	getSessionId?(): string;
	getLeafId?(): string | null;
}

interface SessionManagerLike {
	getEntries?: () => unknown[];
	getEntryCount?: () => number;
	getSessionId?: () => string;
	getLeafId?: () => string | null;
}

/** Adapt an unknown Pi session manager to the reader port, or undefined when unusable. */
export function createSessionUsageSource(manager: unknown): SessionUsageSource | undefined {
	if (typeof manager !== "object" || manager === null) return undefined;
	const candidate = manager as SessionManagerLike;
	const getEntries = typeof candidate.getEntries === "function" ? candidate.getEntries : undefined;
	if (!getEntries) return undefined;
	const getEntryCount = typeof candidate.getEntryCount === "function" ? candidate.getEntryCount : undefined;
	const getSessionId = typeof candidate.getSessionId === "function" ? candidate.getSessionId : undefined;
	const getLeafId = typeof candidate.getLeafId === "function" ? candidate.getLeafId : undefined;

	return {
		getEntries: () => getEntries.call(manager),
		...(getEntryCount ? { getEntryCount: () => getEntryCount.call(manager) } : {}),
		...(getSessionId ? { getSessionId: () => getSessionId.call(manager) } : {}),
		...(getLeafId ? { getLeafId: () => getLeafId.call(manager) } : {}),
	};
}

/** Sum the usage of every entry that carries one. Unknown entries are skipped. */
export function sumSessionUsage(entries: Iterable<unknown>): SessionUsage {
	const total: SessionUsage = { ...EMPTY_SESSION_USAGE };
	for (const entry of entries) {
		if (typeof entry !== "object" || entry === null) continue;
		const e = entry as { type?: unknown; usage?: unknown; message?: { role?: unknown; usage?: unknown } | null };
		if (e.type === "usage") {
			addUsage(total, e.usage);
		} else if (e.type === "compaction" || e.type === "branch_summary") {
			addUsage(total, e.usage);
		} else if (e.type === "message" && e.message) {
			const role = e.message.role;
			if (role === "assistant" || role === "toolResult") addUsage(total, e.message.usage);
		}
	}
	return total;
}
