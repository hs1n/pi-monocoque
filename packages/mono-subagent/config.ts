/**
 * Per-profile model selection, read from the family's shared `models.json`.
 *
 * rpiv-pi's `/mono-models` writes the file; this package only reads the slice it
 * needs: `agents.<brief>`, `agents.<profile>`, `defaults`, `maxConcurrency`,
 * `subagentTranscripts`, `workerGuard` and `confirmWorker`.
 * An `agents` key that is not a profile name is a brief override. Both leaf
 * shapes are accepted — `"provider/model"` or `{ model?, thinking? }`.
 * The read is fail-soft: a missing or malformed file means "inherit the parent".
 */

import { loadJsonConfigWithLegacyFallback } from "@hs1n/rpiv-config";
import { PROFILE_NAMES, type ProfileName } from "./details.js";

export const CONFIG_NAME = "mono-pi";
export const CONFIG_FILE = "models.json";

/** Concurrent children when `maxConcurrency` is absent or invalid. */
export const DEFAULT_MAX_CONCURRENCY = 6;

/**
 * What happens before a `worker` starts: ask the user, start, or refuse.
 * Mirrored as `CONFIRM_WORKER_VALUES` in the orchestrator's models-config.ts (which
 * never value-imports a sibling). Change both together.
 */
export const CONFIRM_WORKER_MODES = ["ask", "allow", "deny"] as const;
export type ConfirmWorkerMode = (typeof CONFIRM_WORKER_MODES)[number];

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
	/** `agents.<brief>` entries: every `agents` key that is not a profile name. */
	briefs: Map<string, ProfileModelSelection>;
	defaults?: ProfileModelSelection;
	maxConcurrency: number;
	/** Save each child's transcript to a file. `false` in models.json turns it off. */
	subagentTranscripts: boolean;
	/** Load the worker guard into each `worker` child. `false` in models.json turns it off. */
	workerGuard: boolean;
	/** Before a `worker` starts. Absent or unknown in models.json ⇒ `"ask"`. */
	confirmWorker: ConfirmWorkerMode;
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
	const briefs: SubagentConfig["briefs"] = new Map();
	if (isRecord(obj.agents)) {
		for (const [key, value] of Object.entries(obj.agents)) {
			const entry = parseEntry(value);
			if (!entry) continue;
			if ((PROFILE_NAMES as readonly string[]).includes(key)) profiles[key as ProfileName] = entry;
			else briefs.set(key, entry);
		}
	}
	const max = obj.maxConcurrency;
	return {
		profiles,
		briefs,
		defaults: parseEntry(obj.defaults),
		maxConcurrency: typeof max === "number" && Number.isInteger(max) && max >= 1 ? max : DEFAULT_MAX_CONCURRENCY,
		subagentTranscripts: obj.subagentTranscripts !== false,
		workerGuard: obj.workerGuard !== false,
		confirmWorker: (CONFIRM_WORKER_MODES as readonly unknown[]).includes(obj.confirmWorker)
			? (obj.confirmWorker as ConfirmWorkerMode)
			: "ask",
	};
}

/** Read `models.json` fresh on every call, so a `/mono-models` edit applies to the next dispatch. */
export function loadSubagentConfig(): SubagentConfig {
	try {
		return parseSubagentConfig(loadJsonConfigWithLegacyFallback<unknown>(CONFIG_NAME, CONFIG_FILE));
	} catch {
		return parseSubagentConfig({});
	}
}

/**
 * The child's model and thinking. The precedence is field by field:
 * `agents.<brief>` → `agents.<profile>` → `defaults`. A field that no layer sets
 * stays absent, so the parent's value applies. Thus a brief entry with only
 * `thinking` keeps the model of the profile entry.
 */
export function profileSelection(config: SubagentConfig, profile: ProfileName, brief?: string): ProfileModelSelection {
	return { ...config.defaults, ...config.profiles[profile], ...(brief ? config.briefs.get(brief) : undefined) };
}
