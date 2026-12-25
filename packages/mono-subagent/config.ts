/**
 * Per-profile model selection, read from the family's shared `models.json`.
 *
 * The user edits the file by hand. This package only reads it. The keys are
 * `agents.<profile>`, `defaults`, `maxConcurrency`, `subagentTranscripts`,
 * `workerGuard` and `confirm` (plus the legacy `confirmWorker` for `worker`). An
 * `agents` key that is not a profile name is ignored. Both leaf shapes are
 * accepted — `"provider/model"` or `{ model?, thinking? }`.
 * The read is fail-soft: a missing or malformed file means "inherit the parent".
 */

import { existsSync, readFileSync } from "node:fs";
import {
	configReadCandidates,
	type GuidanceFields,
	loadJsonConfigWithLegacyFallback,
	validateGuidanceFields,
} from "@hs1n/rpiv-config";
import { PROFILE_NAMES, type ProfileName } from "./details.js";

export const CONFIG_NAME = "mono-pi";
export const CONFIG_FILE = "models.json";

/** Concurrent children when `maxConcurrency` is absent or invalid. */
export const DEFAULT_MAX_CONCURRENCY = 6;

/**
 * What happens before a profile starts: ask the user, start, or refuse.
 */
export const CONFIRM_MODES = ["ask", "allow", "deny"] as const;
export type ConfirmMode = (typeof CONFIRM_MODES)[number];

/** The confirm mode of a profile when `models.json` names none. */
export const DEFAULT_CONFIRM_MODE: ConfirmMode = "allow";

function parseConfirmMode(value: unknown): ConfirmMode | undefined {
	return (CONFIRM_MODES as readonly unknown[]).includes(value) ? (value as ConfirmMode) : undefined;
}

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

export interface ProfileModelSelection {
	/** `"provider/model"`; absent ⇒ the parent session's model. */
	model?: string;
	/** Absent ⇒ the parent session's thinking level. */
	thinking?: ThinkingLevel;
}

export interface SubagentConfig {
	profiles: Partial<Record<ProfileName, ProfileModelSelection>>;
	defaults?: ProfileModelSelection;
	maxConcurrency: number;
	/** Save each child's transcript to a file. `false` in models.json turns it off. */
	subagentTranscripts: boolean;
	/** Load the worker guard into each `worker` child. `false` in models.json turns it off. */
	workerGuard: boolean;
	/** Before a dispatch of each profile starts. Absent or unknown in models.json ⇒ `"allow"`. */
	confirm: Record<ProfileName, ConfirmMode>;
	/** Optional `guidance` overrides for the `Agent` tool description and prompt text. */
	guidance: GuidanceFields;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseEntry(entry: unknown): ProfileModelSelection | undefined {
	if (typeof entry === "string") return entry ? { model: entry } : undefined;
	if (!isRecord(entry)) return undefined;
	const out: ProfileModelSelection = {};
	if (typeof entry.model === "string" && entry.model) out.model = entry.model;
	if (typeof entry.thinking === "string" && (THINKING_LEVELS as readonly string[]).includes(entry.thinking)) {
		out.thinking = entry.thinking as ThinkingLevel;
	}
	return out.model || out.thinking ? out : undefined;
}

/** Parse a raw `models.json` object. Unknown keys are ignored. */
export function parseSubagentConfig(raw: unknown): SubagentConfig {
	const obj = isRecord(raw) ? raw : {};
	const profiles: SubagentConfig["profiles"] = {};
	if (isRecord(obj.agents)) {
		for (const name of PROFILE_NAMES) {
			const entry = parseEntry(obj.agents[name]);
			if (entry) profiles[name] = entry;
		}
	}
	// `confirm.<profile>` wins over the legacy `confirmWorker` (worker only), which
	// wins over a bare string `confirm` that applies to every profile.
	const rawConfirm = obj.confirm;
	const sharedConfirm = parseConfirmMode(rawConfirm);
	const confirmByProfile = isRecord(rawConfirm) ? rawConfirm : undefined;
	const legacyWorkerConfirm = parseConfirmMode(obj.confirmWorker);
	const confirm = {} as Record<ProfileName, ConfirmMode>;
	for (const name of PROFILE_NAMES) {
		const own = confirmByProfile ? parseConfirmMode(confirmByProfile[name]) : undefined;
		const legacy = name === "worker" ? legacyWorkerConfirm : undefined;
		confirm[name] = own ?? legacy ?? sharedConfirm ?? DEFAULT_CONFIRM_MODE;
	}
	const max = obj.maxConcurrency;
	return {
		profiles,
		defaults: parseEntry(obj.defaults),
		maxConcurrency: typeof max === "number" && Number.isInteger(max) && max >= 1 ? max : DEFAULT_MAX_CONCURRENCY,
		subagentTranscripts: obj.subagentTranscripts !== false,
		workerGuard: obj.workerGuard !== false,
		confirm,
		guidance: validateGuidanceFields(obj.guidance),
	};
}

/** Whether the `models.json` that would be read exists but is not valid JSON. */
function configIsUnreadable(): boolean {
	const found = configReadCandidates(CONFIG_NAME, CONFIG_FILE).find((path) => existsSync(path));
	if (found === undefined) return false;
	try {
		JSON.parse(readFileSync(found, "utf-8"));
		return false;
	} catch {
		return true;
	}
}

/**
 * Read `models.json` fresh on every call, so an edit applies to the next dispatch.
 * A file that does not parse may hold a `confirm` of "deny" or "ask": every
 * profile then asks (and is refused with no UI to ask in) rather than starting
 * unasked.
 */
export function loadSubagentConfig(): SubagentConfig {
	let config: SubagentConfig;
	try {
		config = parseSubagentConfig(loadJsonConfigWithLegacyFallback<unknown>(CONFIG_NAME, CONFIG_FILE));
	} catch {
		config = parseSubagentConfig({});
	}
	if (configIsUnreadable()) {
		for (const name of PROFILE_NAMES) config.confirm[name] = "ask";
	}
	return config;
}

/**
 * The child's model and thinking. The precedence is field by field:
 * `agents.<profile>` → `defaults`. A field that no layer sets stays absent, so the
 * parent's value applies.
 */
export function profileSelection(config: SubagentConfig, profile: ProfileName): ProfileModelSelection {
	return { ...config.defaults, ...config.profiles[profile] };
}
