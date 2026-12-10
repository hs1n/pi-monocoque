/**
 * Per-role model selection, read from the family's shared `models.json`.
 *
 * rpiv-pi's `/mono-models` writes the file; this package only reads the slice it
 * needs: `agents.<role>` (falling back to `defaults`) and `maxConcurrency`. Both
 * leaf shapes are accepted — `"provider/model"` or `{ model?, thinking? }`.
 * The read is fail-soft: a missing or malformed file means "inherit the parent".
 */

import { loadJsonConfigWithLegacyFallback } from "@hs1n/rpiv-config";
import type { RoleName } from "./roles.js";

export const CONFIG_NAME = "mono-pi";
export const CONFIG_FILE = "models.json";

/** Concurrent children when `maxConcurrency` is absent or invalid. */
export const DEFAULT_MAX_CONCURRENCY = 6;

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

export interface RoleModelSelection {
	/** `"provider/model"`; absent ⇒ the parent session's model. */
	model?: string;
	/** Absent ⇒ the parent session's thinking level. */
	thinking?: ThinkingLevel;
}

export interface SubagentConfig {
	roles: Partial<Record<RoleName, RoleModelSelection>>;
	defaults?: RoleModelSelection;
	maxConcurrency: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseEntry(entry: unknown): RoleModelSelection | undefined {
	if (typeof entry === "string") return entry ? { model: entry } : undefined;
	if (!isRecord(entry)) return undefined;
	const out: RoleModelSelection = {};
	if (typeof entry.model === "string" && entry.model) out.model = entry.model;
	if (typeof entry.thinking === "string" && (THINKING_LEVELS as readonly string[]).includes(entry.thinking)) {
		out.thinking = entry.thinking as ThinkingLevel;
	}
	return out.model || out.thinking ? out : undefined;
}

/** Parse a raw `models.json` object. Unknown keys are ignored. */
export function parseSubagentConfig(raw: unknown): SubagentConfig {
	const obj = isRecord(raw) ? raw : {};
	const roles: SubagentConfig["roles"] = {};
	if (isRecord(obj.agents)) {
		for (const role of ["plan", "do", "check", "act"] as const) {
			const entry = parseEntry(obj.agents[role]);
			if (entry) roles[role] = entry;
		}
	}
	const max = obj.maxConcurrency;
	return {
		roles,
		defaults: parseEntry(obj.defaults),
		maxConcurrency: typeof max === "number" && Number.isInteger(max) && max >= 1 ? max : DEFAULT_MAX_CONCURRENCY,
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

/** `agents.<role>` wins field by field over `defaults`. */
export function roleSelection(config: SubagentConfig, role: RoleName): RoleModelSelection {
	return { ...config.defaults, ...config.roles[role] };
}
