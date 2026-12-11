/**
 * models-config — TypeBox schema, loader, and codec for
 * ~/.config/mono-pi/models.json.
 *
 * Per-subagent-profile and per-skill model/effort overrides. Fail-soft: missing or
 * malformed JSON degrades to empty config (no overrides). Unknown model
 * strings pass through to modelRegistry.find — the host rejects what it
 * doesn't recognise.
 *
 * Follows the rpiv-telemetry/config.ts pattern: TypeBox schema → validateConfig →
 * per-field defaults. The config is cached after the first call (session-scoped) so edits
 * take effect on the next session start or /mono-models write.
 *
 * `agents.<profile>` (scout | worker), `agents.<brief>`, `maxConcurrency`,
 * `subagentTranscripts`, `workerGuard` and `confirmWorker` are read by
 * `@hs1n/mono-subagent`, which parses its own slice of this file; this module
 * owns the schema, the picker's writes and the skill cascade.
 */

import type { ModelThinkingLevel, ThinkingLevel } from "@earendil-works/pi-ai";
import { configPath, loadJsonConfigWithLegacyFallback, validateConfig } from "@hs1n/rpiv-config";
import { type Static, Type } from "typebox";
import {
	resolveSubagentKeys,
	SUBAGENT_KEY_SCHEMAS,
	type SubagentKeys,
	warnInvalidSubagentKeys,
} from "./models-config-subagent.js";

// ---------------------------------------------------------------------------
// Thinking levels.
//
// The host's setThinkingLevel (pi-agent-core ThinkingLevel) AND agent
// frontmatter both accept "off" — "off" is a first-class level meaning "no
// reasoning" (it's even the session default). models.json therefore persists
// every value. Note the distinction from ABSENCE: a missing `thinking`
// field means "inherit the session/baseline level"; an explicit "off" means
// "disable reasoning". THINKING_LEVEL_VALUES (the graded reasoning levels) is
// kept for surfaces that list only the graded levels (e.g. the picker).
// ---------------------------------------------------------------------------

/** The graded reasoning levels (excludes "off"). */
export const THINKING_LEVEL_VALUES = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevelValue = (typeof THINKING_LEVEL_VALUES)[number];

/** All persistable thinking values, including the explicit "off" (disable reasoning). */
export const MODEL_THINKING_LEVEL_VALUES = ["off", ...THINKING_LEVEL_VALUES] as const;
export type ModelThinkingLevelValue = (typeof MODEL_THINKING_LEVEL_VALUES)[number];

// Guards: the local vocabulary must stay in lockstep with pi-ai's thinking-level
// universe (type-only imports — erased at runtime, no runtime dep). If pi-ai
// adds or removes a level, the bidirectional extends checks fail and this file
// won't compile until the arrays follow. They also make casts of
// pi.getThinkingLevel() to the local types provably safe.
type _GradedLevelsMatchPiAi = ThinkingLevelValue extends ThinkingLevel
	? ThinkingLevel extends ThinkingLevelValue
		? true
		: never
	: never;
const _gradedLevelsMatchPiAi: _GradedLevelsMatchPiAi = true;
type _PersistableLevelsMatchPiAi = ModelThinkingLevelValue extends ModelThinkingLevel
	? ModelThinkingLevel extends ModelThinkingLevelValue
		? true
		: never
	: never;
const _persistableLevelsMatchPiAi: _PersistableLevelsMatchPiAi = true;

// ---------------------------------------------------------------------------
// TypeBox schemas
// ---------------------------------------------------------------------------

const ThinkingLevelSchema = Type.Union(
	[
		Type.Literal("off"),
		Type.Literal("minimal"),
		Type.Literal("low"),
		Type.Literal("medium"),
		Type.Literal("high"),
		Type.Literal("xhigh"),
		Type.Literal("max"),
	] as const,
	{ description: "Effort/thinking level: off | minimal | low | medium | high | xhigh | max" },
);

// Guard: schema literals must stay in lockstep with MODEL_THINKING_LEVEL_VALUES.
// If either drifts, the bidirectional extends check fails and this won't compile.
type _ThinkingLevelsInSync =
	Static<typeof ThinkingLevelSchema> extends ModelThinkingLevelValue
		? ModelThinkingLevelValue extends Static<typeof ThinkingLevelSchema>
			? true
			: never
		: never;
const _thinkingLevelsInSync: _ThinkingLevelsInSync = true;

/**
 * Model config leaf: either a bare model string ("provider/modelId")
 * or an object with optional thinking level. Slash is canonical; legacy
 * colon-form ("provider:modelId") is still accepted on read by parseModelKey.
 */
const ModelEntrySchema = Type.Union(
	[
		Type.String({ description: 'Model shorthand: "provider/modelId" (colon-form accepted for back-compat)' }),
		Type.Object(
			{
				model: Type.Optional(
					Type.String({
						description: 'Model in "provider/modelId" format (colon-form accepted for back-compat)',
					}),
				),
				thinking: Type.Optional(ThinkingLevelSchema),
				extensions: Type.Optional(
					Type.Array(Type.String(), {
						description:
							"Ignored. Accepted so an older models.json still validates — a subagent profile fixes its own extensions",
					}),
				),
				tools: Type.Optional(
					Type.Array(Type.String(), {
						description:
							"Ignored. Accepted so an older models.json still validates — a subagent profile fixes its own tools",
					}),
				),
			},
			{ additionalProperties: false },
		),
	],
	{ description: "Model config: string shorthand or { model?, thinking? } object" },
);

/**
 * Top-level models.json schema.
 *
 * `defaults` cascades into agents and skills entries.
 * `agents` keys are the subagent profiles (scout, worker) or brief names. A
 * brief key wins over its profile key, field by field, in mono-subagent.
 * `skills` keys match the post-alias skill name (the parsed name on the
 * standalone-skill bracket path).
 *
 * `Type.Record(Type.String(), …)` wrappers are structurally dynamic and cannot
 * stamp `additionalProperties: false` — record-key typos (`skills.committ`)
 * pass schema validation by design and fall through to the defaults cascade at
 * lookup. `findUnknownModelKeys` (wired into session_start by
 * models-config-validate.ts) is the runtime warn-on-miss safety net.
 */
const ModelsConfigSchema = Type.Object(
	{
		defaults: Type.Optional(ModelEntrySchema),
		agents: Type.Optional(Type.Record(Type.String(), ModelEntrySchema)),
		skills: Type.Optional(Type.Record(Type.String(), ModelEntrySchema)),
		maxConcurrency: Type.Optional(
			Type.Integer({
				minimum: 1,
				description: "Most subagents running at once (read by @hs1n/mono-subagent; default 6 when absent/invalid)",
			}),
		),
		...SUBAGENT_KEY_SCHEMAS,
	},
	{ additionalProperties: false },
);

export type ModelsConfigSchema = Static<typeof ModelsConfigSchema>;

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/** Resolved model config entry — after schema validation and cascade. */
export interface ResolvedModelConfig {
	model?: string;
	/** Explicit level incl. "off" (disable). Absent ⇒ inherit session/baseline. */
	thinking?: ModelThinkingLevelValue;
}

/** The resolved config shape returned by loadModelsConfig. */
export interface ModelsConfig extends SubagentKeys {
	defaults?: ResolvedModelConfig;
	agents?: Record<string, ResolvedModelConfig>;
	skills?: Record<string, ResolvedModelConfig>;
	/** Subagent concurrency cap, passed through for @hs1n/mono-subagent. */
	maxConcurrency?: number;
}

// ---------------------------------------------------------------------------
// Helper — resolve a ModelEntry (string or object) to ResolvedModelConfig.
// ---------------------------------------------------------------------------

/** Resolve a raw ModelEntry value to a ResolvedModelConfig. */
function resolveModelEntry(entry: unknown): ResolvedModelConfig {
	if (typeof entry === "string") {
		return { model: entry };
	}
	if (typeof entry === "object" && entry !== null) {
		const obj = entry as Record<string, unknown>;
		const result: ResolvedModelConfig = {};
		if (typeof obj.model === "string") {
			result.model = obj.model;
		}
		if (typeof obj.thinking === "string") {
			if (MODEL_THINKING_LEVEL_VALUES.includes(obj.thinking as ModelThinkingLevelValue)) {
				result.thinking = obj.thinking as ModelThinkingLevelValue;
			} else {
				console.warn(
					`[mono] models.json: unknown thinking level "${obj.thinking}" — valid values: ${MODEL_THINKING_LEVEL_VALUES.join(", ")}`,
				);
			}
		}
		return result;
	}
	return {};
}

// ---------------------------------------------------------------------------
// Config load — fail-soft, validate, cascade defaults
// ---------------------------------------------------------------------------

export const CONFIG_PATH = configPath("mono-pi", "models.json");

/** Session-scoped cache — populated on first call, cleared by invalidateModelsConfigCache(). */
let modelsConfigCache: ModelsConfig | undefined;

/** Load, validate, and resolve models.json. Returns empty config on any failure. */
export function loadModelsConfig(): ModelsConfig {
	if (modelsConfigCache !== undefined) return modelsConfigCache;

	const raw = loadJsonConfigWithLegacyFallback<ModelsConfigSchema>("mono-pi", "models.json");
	const validated = validateConfig(ModelsConfigSchema, raw);

	const defaults = resolvedEntry(validated.defaults);
	// `tools` / `extensions` fed the old named-agent frontmatter. A subagent
	// profile fixes its own, so the fields are accepted (an older file still validates)
	// and ignored, with one warn per load.
	if (hasRetiredAgentFields(validated)) {
		console.warn(
			"[mono] models.json: `extensions`/`tools` are ignored — subagent profiles (scout/worker) fix their own tools",
		);
	}
	const agents: Record<string, ResolvedModelConfig> = {};
	const skills: Record<string, ResolvedModelConfig> = {};

	if (validated.agents && typeof validated.agents === "object") {
		for (const [name, entry] of Object.entries(validated.agents)) {
			agents[name] = resolvedEntryWithCascade(entry, defaults);
		}
	}

	if (validated.skills && typeof validated.skills === "object") {
		for (const [name, entry] of Object.entries(validated.skills)) {
			skills[name] = resolvedEntryWithCascade(entry, defaults);
		}
	}

	const result: ModelsConfig = {
		defaults,
		agents: Object.keys(agents).length > 0 ? agents : undefined,
		skills: Object.keys(skills).length > 0 ? skills : undefined,
		maxConcurrency: validated.maxConcurrency,
		...resolveSubagentKeys(validated),
	};
	warnInvalidSubagentKeys(raw);
	modelsConfigCache = result;
	return result;
}

/** Invalidate the session-scoped models.json cache. Called in production by
 *  /mono-models after config mutations, and in tests
 *  via test/setup.ts beforeEach. */
export function invalidateModelsConfigCache(): void {
	modelsConfigCache = undefined;
}

function entryHasRetiredFields(entry: unknown): boolean {
	return typeof entry === "object" && entry !== null && ("tools" in entry || "extensions" in entry);
}

/** True when any entry still carries the retired per-agent `tools` / `extensions` fields. */
function hasRetiredAgentFields(config: ModelsConfigSchema): boolean {
	const entries = [config.defaults, ...Object.values(config.agents ?? {}), ...Object.values(config.skills ?? {})];
	return entries.some(entryHasRetiredFields);
}

/** Resolve a single entry (no cascade). */
function resolvedEntry(entry: unknown): ResolvedModelConfig | undefined {
	if (entry === undefined || entry === null) return undefined;
	const resolved = resolveModelEntry(entry);
	if (Object.keys(resolved).length === 0) return undefined;
	return resolved;
}

/** Resolve with cascade: object fields override defaults. */
function resolvedEntryWithCascade(entry: unknown, defaults?: ResolvedModelConfig): ResolvedModelConfig {
	const resolved = resolveModelEntry(entry);
	return {
		...defaults,
		...resolved,
	};
}

// ---------------------------------------------------------------------------
// Query helpers
// ---------------------------------------------------------------------------

/**
 * Per-skill cascade lookup, used by the standalone-skill bracket.
 *
 * Cascade (most-specific first):
 *   1. skills[skill]   — per-skill (post-alias target)
 *   2. defaults        — fallback
 *
 * Each layer was already composed against `defaults` at load time
 * (`resolvedEntryWithCascade`), so falling through layers never loses a field.
 * Two configured layers do NOT per-field merge with each other — whole-entry
 * replace at lookup.
 *
 * Pass `skill: undefined` to skip the skill rung; all missing → returns
 * `config.defaults`.
 */
export function resolveSkillModel(config: ModelsConfig, args: { skill?: string }): ResolvedModelConfig | undefined {
	const { skill } = args;
	if (skill) {
		const perSkill = config.skills?.[skill];
		if (perSkill) return perSkill;
	}
	return config.defaults;
}

// ---------------------------------------------------------------------------
// Warn-on-miss — surface record-key typos that schema validation can't catch.
// ---------------------------------------------------------------------------

/**
 * Known valid keys per axis, supplied by the call site that can determine them
 * (the subagent profiles and brief names, the skill registry). An axis whose list is `undefined` is
 * SKIPPED — its key universe couldn't be determined, so its configured keys are
 * never falsely reported as unknown.
 */
export interface KnownModelKeys {
	agents?: readonly string[];
	skills?: readonly string[];
}

/**
 * Return dotted paths of configured models.json keys that match no known key —
 * e.g. `skills.committ`, `agents.chekc`. Record-key typos pass
 * TypeBox validation (records are structurally dynamic) and silently fall
 * through to the defaults cascade; this surfaces them. Axes with an `undefined`
 * known-list are skipped.
 */
export function findUnknownModelKeys(config: ModelsConfig, known: KnownModelKeys): string[] {
	const unknown: string[] = [];
	const check = (
		obj: Record<string, unknown> | undefined,
		valid: readonly string[] | undefined,
		prefix: string,
	): void => {
		if (!obj || !valid) return;
		const set = new Set(valid);
		for (const key of Object.keys(obj)) {
			if (!set.has(key)) unknown.push(`${prefix}.${key}`);
		}
	};

	check(config.agents, known.agents, "agents");
	check(config.skills, known.skills, "skills");

	return unknown;
}
