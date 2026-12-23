/**
 * guard — the edit-guard verdicts live in `@hs1n/mono-guard-rules` so that
 * `mono-subagent`'s worker guard runs the same checks in a `worker` child.
 * This module keeps the package's local import surface unchanged.
 */

export {
	checkEditInput,
	checkWriteInput,
	countLines,
	DEFAULT_EDIT_GUARD_LIMITS as DEFAULT_LIMITS,
	type EditGuardLimits,
	editNewTexts,
	type GuardVerdict,
	guardGuideline,
	longestRepeatedRun,
	type RepeatedRun,
	writeContent,
} from "@hs1n/mono-guard-rules";
