/**
 * dispatch-state — the one fold of `AgentToolDetails` updates into a dispatch record.
 *
 * The overview folds updates with `foldDispatch`; the overlay's store calls the
 * same fold. This module owns partial-update merging, phase finality, array
 * snapshots and the `recentCalls` → `recentTools` fallback. The overview's
 * batch policy and the store's session lifetime stay with their callers.
 */

import { type AgentPhase, type AgentToolDetails, PROFILE_NAMES, type ProfileName } from "./details.js";

const PHASES: ReadonlySet<string> = new Set(["queued", "running", "done", "error", "aborted"]);
const FINAL_PHASES: ReadonlySet<string> = new Set(["done", "error", "aborted"]);

/** The most dispatches the store keeps before it drops the oldest final one. */
export const MAX_DISPATCHES = 50;

/** True when the phase ends a dispatch. */
export function isFinalPhase(phase: AgentPhase): boolean {
	return FINAL_PHASES.has(phase);
}

/** One dispatch of a session, as the fold produces it. */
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
	record(id: string, details?: Partial<AgentToolDetails>, now?: number): void;
	/** True when this session has a record for `id`. */
	has(id: string): boolean;
	/** The records, in the order of their first update. */
	entries(): DispatchRecord[];
	/** Forget every dispatch (a new session). */
	clear(): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function has(value: object, key: PropertyKey): boolean {
	return Object.hasOwn(value, key);
}

function text(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function finite(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function stringList(value: unknown): string[] | undefined {
	if (!Array.isArray(value)) return undefined;
	return value.filter((item): item is string => typeof item === "string");
}

function profileName(value: unknown): ProfileName | undefined {
	return typeof value === "string" && (PROFILE_NAMES as readonly string[]).includes(value)
		? (value as ProfileName)
		: undefined;
}

function phaseName(value: unknown): AgentPhase | undefined {
	return typeof value === "string" && PHASES.has(value) ? (value as AgentPhase) : undefined;
}

function tokenCounts(value: unknown): { input: number; output: number; total: number } | undefined {
	if (!isRecord(value)) return undefined;
	return {
		input: finite(value.input) ?? 0,
		output: finite(value.output) ?? 0,
		total: finite(value.total) ?? 0,
	};
}

/**
 * Sanitize a persisted or streamed details value without filling defaults.
 * render.ts reads old results through this; any missing or malformed field is
 * simply absent, never a crash.
 */
export function normalizeDetails(value: unknown): Partial<AgentToolDetails> {
	const raw = isRecord(value) ? value : {};
	const out: Partial<AgentToolDetails> = {};
	const profile = profileName(raw.profile);
	if (profile) out.profile = profile;
	const description = text(raw.description);
	if (description !== undefined) out.description = description;
	const phase = phaseName(raw.phase);
	if (phase) out.phase = phase;
	const model = text(raw.model);
	if (model !== undefined) out.model = model;
	const stopReason = text(raw.stopReason);
	if (stopReason !== undefined) out.stopReason = stopReason;
	const queuePosition = finite(raw.queuePosition);
	if (queuePosition !== undefined) out.queuePosition = queuePosition;
	const toolCalls = finite(raw.toolCalls);
	if (toolCalls !== undefined) out.toolCalls = toolCalls;
	const recentTools = stringList(raw.recentTools);
	if (recentTools !== undefined) out.recentTools = [...recentTools];
	const recentCalls = stringList(raw.recentCalls);
	if (recentCalls !== undefined) out.recentCalls = [...recentCalls];
	const tokens = tokenCounts(raw.tokens);
	if (tokens) out.tokens = tokens;
	const cost = finite(raw.cost);
	if (cost !== undefined) out.cost = cost;
	const durationMs = finite(raw.durationMs);
	if (durationMs !== undefined) out.durationMs = durationMs;
	const error = text(raw.error);
	if (error !== undefined) out.error = error;
	const transcriptPath = text(raw.transcriptPath);
	if (transcriptPath !== undefined) out.transcriptPath = transcriptPath;
	return out;
}

/** Merge one partial update into the previous details; arrays are snapshotted. */
export function mergeDetails(
	previous: AgentToolDetails | undefined,
	incoming: Partial<AgentToolDetails> | undefined,
): AgentToolDetails {
	const raw = isRecord(incoming) ? incoming : {};
	const normalized = normalizeDetails(raw);
	const previousRecentTools = previous?.recentTools ?? [];
	const rawRecentTools = has(raw, "recentTools") ? normalized.recentTools : undefined;
	const rawRecentCalls = has(raw, "recentCalls") ? normalized.recentCalls : undefined;
	const recentTools = rawRecentTools ?? previousRecentTools;
	const recentCalls = has(raw, "recentCalls") ? rawRecentCalls : previous?.recentCalls;
	const previousTokens = previous?.tokens ?? { input: 0, output: 0, total: 0 };
	const rawTokens = isRecord(raw.tokens) ? raw.tokens : undefined;
	const tokens = rawTokens
		? {
				input: finite(rawTokens.input) ?? previousTokens.input,
				output: finite(rawTokens.output) ?? previousTokens.output,
				total: finite(rawTokens.total) ?? previousTokens.total,
			}
		: previousTokens;

	const details: AgentToolDetails = {
		profile: normalized.profile ?? previous?.profile ?? "scout",
		description: normalized.description ?? previous?.description ?? "",
		phase: normalized.phase ?? previous?.phase ?? "running",
		toolCalls: normalized.toolCalls ?? previous?.toolCalls ?? 0,
		recentTools: [...recentTools],
		tokens: { ...tokens },
		cost: normalized.cost ?? previous?.cost ?? 0,
		durationMs: normalized.durationMs ?? previous?.durationMs ?? 0,
	};
	if (recentCalls !== undefined) details.recentCalls = [...recentCalls];

	const model = has(raw, "model") ? normalized.model : previous?.model;
	if (model !== undefined) details.model = model;
	const stopReason = has(raw, "stopReason") ? normalized.stopReason : previous?.stopReason;
	if (stopReason !== undefined) details.stopReason = stopReason;
	const queuePosition = has(raw, "queuePosition") ? normalized.queuePosition : previous?.queuePosition;
	if (queuePosition !== undefined) details.queuePosition = queuePosition;
	const error = has(raw, "error") ? normalized.error : previous?.error;
	if (error !== undefined) details.error = error;
	const transcriptPath = has(raw, "transcriptPath") ? normalized.transcriptPath : previous?.transcriptPath;
	if (transcriptPath !== undefined) details.transcriptPath = transcriptPath;
	return details;
}

/** Fold one update into a dispatch record, keeping its start time and first final time. */
export function foldDispatch(
	previous: DispatchRecord | undefined,
	id: string,
	incoming: Partial<AgentToolDetails> | undefined,
	now: number,
): DispatchRecord {
	const details = mergeDetails(previous?.details, incoming);
	const endedAt = isFinalPhase(details.phase) ? (previous?.endedAt ?? now) : undefined;
	const record: DispatchRecord = {
		id,
		details,
		startedAt: previous?.startedAt ?? now,
		updatedAt: now,
	};
	if (endedAt !== undefined) record.endedAt = endedAt;
	return record;
}

/** The latest call summaries, falling back to the bare tool names of older results. */
export function recentCallsOf(
	details: Partial<Pick<AgentToolDetails, "recentCalls" | "recentTools">> | undefined,
	limit = 5,
): string[] {
	const calls = stringList(details?.recentCalls) ?? [];
	const list = calls.length > 0 ? calls : (stringList(details?.recentTools) ?? []);
	if (!Number.isFinite(limit) || limit < 0) return [...list];
	const count = Math.floor(limit);
	return count === 0 ? [] : list.slice(-count);
}

/** The newest call summary in the details, or the newest tool name of an older result. */
export function lastToolCallOf(
	details: Partial<Pick<AgentToolDetails, "recentCalls" | "recentTools">> | undefined,
): string | undefined {
	for (const list of [stringList(details?.recentCalls) ?? [], stringList(details?.recentTools) ?? []]) {
		for (let i = list.length - 1; i >= 0; i--) {
			const value = text(list[i]);
			if (value) return value;
		}
	}
	return undefined;
}

/** The latest details of each dispatch of this session. */
export function createDispatchStore(clock: () => number = Date.now): DispatchStore {
	const records = new Map<string, DispatchRecord>();

	return {
		record(id, details, now = clock()) {
			const previous = records.get(id);
			if (!previous && records.size >= MAX_DISPATCHES) {
				const victim =
					[...records.values()].find((record) => record.endedAt !== undefined) ?? records.values().next().value;
				if (victim) records.delete(victim.id);
			}
			records.set(id, foldDispatch(previous, id, details, now));
		},
		has(id) {
			return records.has(id);
		},
		entries() {
			return [...records.values()];
		},
		clear() {
			records.clear();
		},
	};
}
