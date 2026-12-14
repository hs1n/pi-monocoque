/**
 * models-config-subagent — the models.json keys that only `@hs1n/mono-subagent`
 * reads: `subagentTranscripts`, `workerGuard` and `confirmWorker`.
 *
 * models-config.ts owns the schema; this module holds the slice of it for these
 * keys, so the schema accepts them (`additionalProperties: false`), plus their
 * value check. mono-subagent parses the same keys in its own config.ts. orchestrator
 * never value-imports a sibling, so the values are mirrored, not imported.
 */

import { Type } from "typebox";

/** The `confirmWorker` values. Mirrors `CONFIRM_WORKER_MODES` in mono-subagent's config.ts: change both together. */
export const CONFIRM_WORKER_VALUES = ["ask", "allow", "deny"] as const;
export type ConfirmWorkerValue = (typeof CONFIRM_WORKER_VALUES)[number];

/** Schema properties for the top-level models.json object. */
export const SUBAGENT_KEY_SCHEMAS = {
	subagentTranscripts: Type.Optional(
		Type.Boolean({
			description: "Save each subagent's transcript to a file (read by @hs1n/mono-subagent; default true)",
		}),
	),
	workerGuard: Type.Optional(
		Type.Boolean({
			description:
				"Block git push, sudo, a recursive rm outside the project and writes outside the project in worker subagents (read by @hs1n/mono-subagent; default true)",
		}),
	),
	confirmWorker: Type.Optional(
		Type.Union(
			CONFIRM_WORKER_VALUES.map((v) => Type.Literal(v)),
			{
				description:
					'Before a worker subagent starts: "ask" the user, "allow" without a question, or "deny" (read by @hs1n/mono-subagent; default "ask"; "ask" is an error without an interactive UI)',
			},
		),
	),
};

/** The resolved values; absent ⇒ mono-subagent's default. */
export interface SubagentKeys {
	subagentTranscripts?: boolean;
	workerGuard?: boolean;
	confirmWorker?: ConfirmWorkerValue;
}

function isConfirmWorkerValue(value: unknown): value is ConfirmWorkerValue {
	return (CONFIRM_WORKER_VALUES as readonly unknown[]).includes(value);
}

function booleanOrUndefined(value: unknown): boolean | undefined {
	return typeof value === "boolean" ? value : undefined;
}

/**
 * The valid values of the keys. TypeBox `Clean` drops unknown keys but keeps a
 * value of the wrong type, so each value is checked here.
 */
export function resolveSubagentKeys(validated: Record<string, unknown>): SubagentKeys {
	return {
		subagentTranscripts: booleanOrUndefined(validated.subagentTranscripts),
		workerGuard: booleanOrUndefined(validated.workerGuard),
		confirmWorker: isConfirmWorkerValue(validated.confirmWorker) ? validated.confirmWorker : undefined,
	};
}

/**
 * Warn when a key holds a value of the wrong type. mono-subagent then uses the
 * default, so a typo such as `"confirmWorker": "yes"` would otherwise ask with
 * no feedback. One warn per key, per load.
 */
export function warnInvalidSubagentKeys(raw: unknown): void {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return;
	const obj = raw as Record<string, unknown>;
	for (const key of ["subagentTranscripts", "workerGuard"] as const) {
		if (key in obj && typeof obj[key] !== "boolean") {
			console.warn(`[mono] models.json: "${key}" must be true or false — using the default (true)`);
		}
	}
	if ("confirmWorker" in obj && !isConfirmWorkerValue(obj.confirmWorker)) {
		console.warn(
			`[mono] models.json: "confirmWorker" must be one of ${CONFIRM_WORKER_VALUES.join(", ")} — using the default ("ask")`,
		);
	}
}
