/**
 * Per-profile model selection, read from the family's shared `models.json`.
 *
 * The user edits the file by hand. This package only reads it. The keys are
 * `agents.<profile>`, `defaults`, `maxConcurrency`, `subagentTranscripts`,
 * `workerGuard`, `limits` and `confirm` (plus the legacy `confirmWorker` for `worker`). An
 * `agents` key that is not a profile name is ignored. Both leaf shapes are
 * accepted — `"provider/model"` or `{ model?, thinking? }`.
 * The read is fail-soft: a missing or malformed file means "inherit the parent".
 * A file that does not parse, or that holds a value other than an object, also
 * makes every profile ask first and turns transcripts off.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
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

/** The turn and wall-time limits of one child. */
export interface ProfileLimits {
	maxTurns: number;
	wallTimeMs: number;
}

const MINUTE_MS = 60_000;

/** The limits of each profile when `limits` in models.json sets none. */
export const DEFAULT_LIMITS: Readonly<Record<ProfileName, Readonly<ProfileLimits>>> = {
	scout: { maxTurns: 50, wallTimeMs: 15 * MINUTE_MS },
	reviewer: { maxTurns: 50, wallTimeMs: 15 * MINUTE_MS },
	worker: { maxTurns: 50, wallTimeMs: 30 * MINUTE_MS },
};

/** The longest wall time that `setTimeout` can wait: a longer one fires at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** Each warning text already given: the file is read on every dispatch. */
const warnedBadValue = new Set<string>();

function warnOnce(text: string): void {
	if (warnedBadValue.has(text)) return;
	warnedBadValue.add(text);
	console.warn(text);
}

function shownValue(value: unknown): string {
	return String(JSON.stringify(value)).slice(0, 80);
}

/**
 * What happens before a profile starts: ask the user, start, or refuse.
 */
export const CONFIRM_MODES = ["ask", "allow", "deny"] as const;
export type ConfirmMode = (typeof CONFIRM_MODES)[number];

/** The confirm mode of a profile when `models.json` names none. */
export const DEFAULT_CONFIRM_MODE: ConfirmMode = "allow";

function isConfirmMode(value: unknown): value is ConfirmMode {
	return (CONFIRM_MODES as readonly unknown[]).includes(value);
}

/** `profile=value` of each unknown confirm value already warned about: the file is read on every dispatch. */
const warnedUnknownConfirm = new Set<string>();

/**
 * The confirm mode that a present `confirm` value gives a profile. An absent value
 * gives `undefined`, so the next key in the precedence decides. An unknown value
 * gives `"ask"` and one warning: it may be a typo of `"ask"` or `"deny"`.
 */
function confirmModeFor(profile: ProfileName, value: unknown): ConfirmMode | undefined {
	if (value === undefined) return undefined;
	if (isConfirmMode(value)) return value;
	const shown = String(JSON.stringify(value)).slice(0, 80);
	const key = `${profile}=${shown}`;
	if (!warnedUnknownConfirm.has(key)) {
		warnedUnknownConfirm.add(key);
		const accepted = CONFIRM_MODES.map((mode) => JSON.stringify(mode)).join(", ");
		console.warn(
			`mono-subagent: unknown confirm value ${shown} for ${profile} in ${CONFIG_FILE}, so ${profile} asks first — use one of ${accepted}`,
		);
	}
	return "ask";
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
	/** Before a dispatch of each profile starts. Absent in models.json ⇒ `"allow"`; unknown ⇒ `"ask"`. */
	confirm: Record<ProfileName, ConfirmMode>;
	/** Optional `guidance` overrides for the `Agent` tool description and prompt text. */
	guidance: GuidanceFields;
	/** The turn and wall-time limit of each profile. */
	limits: Record<ProfileName, ProfileLimits>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseEntry(entry: unknown, where: string): ProfileModelSelection | undefined {
	if (typeof entry === "string") return entry ? { model: entry } : undefined;
	if (!isRecord(entry)) return undefined;
	const out: ProfileModelSelection = {};
	if (typeof entry.model === "string" && entry.model) out.model = entry.model;
	if (typeof entry.thinking === "string" && (THINKING_LEVELS as readonly string[]).includes(entry.thinking)) {
		out.thinking = entry.thinking as ThinkingLevel;
	} else if (entry.thinking !== undefined) {
		warnOnce(
			`mono-subagent: unknown thinking value ${shownValue(entry.thinking)} for ${where} in ${CONFIG_FILE}, so the parent's thinking level applies — use one of ${THINKING_LEVELS.join(", ")}`,
		);
	}
	return out.model || out.thinking ? out : undefined;
}

/**
 * One limit field. A present value that is not valid gives `undefined` and one
 * warning, so the next layer (the shared value, then the default) applies.
 */
function limitField(
	raw: Record<string, unknown> | undefined,
	key: "maxTurns" | "maxMinutes",
	where: string,
	fallback: string,
) {
	const value = raw?.[key];
	if (value === undefined) return undefined;
	if (key === "maxTurns" && typeof value === "number" && Number.isInteger(value) && value >= 1) return value;
	if (key === "maxMinutes" && typeof value === "number" && value > 0 && value * MINUTE_MS <= MAX_TIMER_MS) {
		return value * MINUTE_MS;
	}
	const accepted =
		key === "maxTurns" ? "a whole number of 1 or more" : "a number of minutes above 0 and at most 35791";
	warnOnce(
		`mono-subagent: invalid limits ${where}${key} ${shownValue(value)} in ${CONFIG_FILE}, so ${fallback} applies — use ${accepted}`,
	);
	return undefined;
}

/**
 * `limits.<profile>.{maxTurns,maxMinutes}` wins over the shared
 * `limits.{maxTurns,maxMinutes}`, which wins over `DEFAULT_LIMITS`.
 */
function parseLimits(raw: unknown): Record<ProfileName, ProfileLimits> {
	const shared = isRecord(raw) ? raw : undefined;
	if (raw !== undefined && !shared) {
		warnOnce(
			`mono-subagent: invalid limits ${shownValue(raw)} in ${CONFIG_FILE}, so the defaults apply — use an object such as {"maxTurns": 50, "worker": {"maxMinutes": 30}}`,
		);
	}
	const limits = {} as Record<ProfileName, ProfileLimits>;
	const sharedTurns = limitField(shared, "maxTurns", "", "the default");
	const sharedTime = limitField(shared, "maxMinutes", "", "the default");
	for (const name of PROFILE_NAMES) {
		const entry = shared?.[name];
		const own = isRecord(entry) ? entry : undefined;
		const defaults = DEFAULT_LIMITS[name];
		const turnsFallback =
			sharedTurns !== undefined ? `the shared value ${sharedTurns}` : `the default ${defaults.maxTurns}`;
		const timeFallback =
			sharedTime !== undefined
				? `the shared value ${sharedTime / MINUTE_MS}`
				: `the default ${defaults.wallTimeMs / MINUTE_MS}`;
		if (entry !== undefined && !own) {
			warnOnce(
				`mono-subagent: invalid limits.${name} ${shownValue(entry)} in ${CONFIG_FILE}, so ${turnsFallback} for maxTurns and ${timeFallback} for maxMinutes apply — use an object such as {"maxTurns": 50, "maxMinutes": 30}`,
			);
		}
		limits[name] = {
			maxTurns: limitField(own, "maxTurns", `${name}.`, turnsFallback) ?? sharedTurns ?? defaults.maxTurns,
			wallTimeMs: limitField(own, "maxMinutes", `${name}.`, timeFallback) ?? sharedTime ?? defaults.wallTimeMs,
		};
	}
	return limits;
}

/**
 * Parse a raw `models.json` object. Unknown keys are ignored. `undefined` (no
 * file) gives the defaults. Any other value that is not an object may be a broken
 * edit of a `confirm` of "deny" or "ask", so every profile asks first.
 */
export function parseSubagentConfig(raw: unknown): SubagentConfig {
	if (raw !== undefined && !isRecord(raw)) {
		const config = parseSubagentConfig(undefined);
		for (const name of PROFILE_NAMES) config.confirm[name] = "ask";
		// The file may have held `subagentTranscripts: false`: keep the transcripts off.
		config.subagentTranscripts = false;
		return config;
	}
	const obj = isRecord(raw) ? raw : {};
	const profiles: SubagentConfig["profiles"] = {};
	if (isRecord(obj.agents)) {
		for (const name of PROFILE_NAMES) {
			const entry = parseEntry(obj.agents[name], name);
			if (entry) profiles[name] = entry;
		}
	}
	// `confirm.<profile>` wins over the legacy `confirmWorker` (worker only), which
	// wins over a bare string `confirm` that applies to every profile. The first
	// present value decides; an unknown one gives "ask", not a later key.
	const rawConfirm = obj.confirm;
	const confirmByProfile = isRecord(rawConfirm) ? rawConfirm : undefined;
	const sharedConfirm = confirmByProfile ? undefined : rawConfirm;
	const confirm = {} as Record<ProfileName, ConfirmMode>;
	for (const name of PROFILE_NAMES) {
		confirm[name] =
			confirmModeFor(name, confirmByProfile?.[name]) ??
			(name === "worker" ? confirmModeFor(name, obj.confirmWorker) : undefined) ??
			confirmModeFor(name, sharedConfirm) ??
			DEFAULT_CONFIRM_MODE;
	}
	const max = obj.maxConcurrency;
	const maxValid = typeof max === "number" && Number.isInteger(max) && max >= 1;
	if (max !== undefined && !maxValid) {
		warnOnce(
			`mono-subagent: invalid maxConcurrency ${shownValue(max)} in ${CONFIG_FILE}, so the default ${DEFAULT_MAX_CONCURRENCY} applies — use a whole number of 1 or more`,
		);
	}
	return {
		profiles,
		defaults: parseEntry(obj.defaults, "defaults"),
		maxConcurrency: maxValid ? max : DEFAULT_MAX_CONCURRENCY,
		subagentTranscripts: obj.subagentTranscripts !== false,
		workerGuard: obj.workerGuard !== false,
		confirm,
		guidance: validateGuidanceFields(obj.guidance),
		limits: parseLimits(obj.limits),
	};
}

/** Each version (path, change time, size) of a non-object `models.json` already warned about. */
const warnedNotObject = new Set<string>();

/**
 * Whether the `models.json` that would be read exists but is not valid JSON, or
 * holds a value that is not an object (`[]`, `"x"`, `3`, `null`). The shared
 * loader warns about JSON that does not parse; this function warns once for each
 * version of a file that is not an object, because the loader gives `{}` for it
 * with no warning.
 */
function configIsUnusable(): boolean {
	const found = configReadCandidates(CONFIG_NAME, CONFIG_FILE).find((path) => existsSync(path));
	if (found === undefined) return false;
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(found, "utf-8"));
	} catch {
		return true;
	}
	if (isRecord(parsed)) return false;
	let version = found;
	try {
		const stat = statSync(found);
		version = `${found}@${stat.mtimeMs}@${stat.size}`;
	} catch {
		// unreadable stat: key by path alone
	}
	if (!warnedNotObject.has(version)) {
		warnedNotObject.add(version);
		console.warn(
			`mono-subagent: ${found} does not hold a JSON object, so every profile asks first and transcripts are off`,
		);
	}
	return true;
}

/**
 * Read `models.json` fresh on every call, so an edit applies to the next dispatch.
 * A file that does not parse, or that is not an object, may hold a `confirm` of
 * "deny" or "ask": every profile then asks (and is refused with no UI to ask in)
 * rather than starting unasked. It may also hold `subagentTranscripts: false`,
 * so transcripts are off: the user loses the debug record, not the privacy.
 */
export function loadSubagentConfig(): SubagentConfig {
	let config: SubagentConfig;
	try {
		config = parseSubagentConfig(loadJsonConfigWithLegacyFallback<unknown>(CONFIG_NAME, CONFIG_FILE));
	} catch {
		config = parseSubagentConfig({});
	}
	if (configIsUnusable()) {
		for (const name of PROFILE_NAMES) config.confirm[name] = "ask";
		config.subagentTranscripts = false;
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
