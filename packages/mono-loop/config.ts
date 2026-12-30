/**
 * config — the mono-loop config file.
 *
 * `~/.config/mono-loop/config.json` (XDG-aware through `@hs1n/rpiv-config`).
 * The keys are the four limits: `maxTurns`, `maxDurationHours`, `maxCostUsd`
 * and `maxFailures`. The file is read at each `/loop` start, so a hand edit
 * applies to the next loop. A loop keeps the limits of its start.
 *
 * A loop runs with no person at the keyboard, so the config fails closed. A
 * file that exists but is not a JSON object gives the defaults, which are the
 * strict values, and the caller warns once. A key with a bad value gives its
 * default.
 */

import { existsSync } from "node:fs";
import { configReadCandidates, isMalformedConfig, loadJsonConfig } from "@hs1n/rpiv-config";

export const CONFIG_NAME = "mono-loop";

export interface LoopLimits {
	/** The most loop turns that one loop sends. */
	maxTurns: number;
	/** The most wall time of one loop, in hours. */
	maxDurationHours: number;
	/** The most spend of the session after the loop starts, in US dollars. */
	maxCostUsd: number;
	/** The most failed loop runs in a row: aborted, or ended with an error. */
	maxFailures: number;
}

export const DEFAULT_LIMITS: Readonly<LoopLimits> = Object.freeze({
	maxTurns: 20,
	maxDurationHours: 8,
	maxCostUsd: 1,
	maxFailures: 2,
});

export interface LoadedLoopConfig {
	limits: LoopLimits;
	/** The path of a file that exists but does not parse as a JSON object. */
	malformed?: string;
}

function positiveInteger(value: unknown, fallback: number): number {
	return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : fallback;
}

function positiveNumber(value: unknown, fallback: number): number {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

export function loadLoopConfig(): LoadedLoopConfig {
	const found = configReadCandidates(CONFIG_NAME).find((path) => existsSync(path));
	if (found === undefined) return { limits: { ...DEFAULT_LIMITS } };
	if (isMalformedConfig(found)) return { limits: { ...DEFAULT_LIMITS }, malformed: found };
	const raw = loadJsonConfig<Record<string, unknown>>(found);
	return {
		limits: {
			maxTurns: positiveInteger(raw.maxTurns, DEFAULT_LIMITS.maxTurns),
			maxDurationHours: positiveNumber(raw.maxDurationHours, DEFAULT_LIMITS.maxDurationHours),
			maxCostUsd: positiveNumber(raw.maxCostUsd, DEFAULT_LIMITS.maxCostUsd),
			maxFailures: positiveInteger(raw.maxFailures, DEFAULT_LIMITS.maxFailures),
		},
	};
}

/** The warning for a config file that does not parse. */
export function malformedConfigWarning(path: string): string {
	return `mono-loop config: ${path} is not a JSON object, so the loop uses the default limits (20 turns, 8 h, $1, 2 failures).`;
}
