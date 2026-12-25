/**
 * usage — best-effort usage recording for a side call or child run.
 *
 * The entry does not enter the LLM context, but the footer cost, the session
 * totals and the `/session` per-model breakdown count it. Each caller applies
 * its own provider/model fallback chain and passes the final strings here; the
 * recorder skips an incomplete record and never lets a missing or throwing
 * `appendUsage` fail the call.
 */

import type { Usage } from "@earendil-works/pi-ai";

/** What a caller passes after resolving its own provider/model fallback. */
export interface SideCallUsage {
	/** Source category, e.g. `"subagent"`, `"advisor"`, `"goal"` or `"autoname"`. */
	kind: string;
	provider?: string;
	model?: string;
	usage?: Usage;
	/** Optional qualifier shown with the usage entry. */
	note?: string;
}

/** The complete record handed to the host. */
export interface SideCallUsageEntry {
	kind: string;
	provider: string;
	model: string;
	usage: Usage;
	note?: string;
}

/** The minimal host surface needed to record usage. */
export interface UsageHost {
	appendUsage?: (record: SideCallUsageEntry) => void;
}

/**
 * Record one side call's usage in the parent session, best effort. Returns
 * without recording when the usage, provider or model is absent. A host without
 * `appendUsage`, or one whose `appendUsage` throws, is ignored.
 */
export function recordSideCallUsage(host: UsageHost | undefined, record: SideCallUsage): void {
	const { kind, usage, note } = record;
	const provider = record.provider;
	const model = record.model;
	if (!usage || !provider || !model) return;
	const entry: SideCallUsageEntry =
		note === undefined ? { kind, provider, model, usage } : { kind, provider, model, usage, note };
	try {
		host?.appendUsage?.(entry);
	} catch {
		// best effort: usage reporting must never fail the caller's run
	}
}
