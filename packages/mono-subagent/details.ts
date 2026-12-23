import type { TruncationResult } from "@earendil-works/pi-coding-agent";

/**
 * The `details` object of an `Agent` tool result and of its progress updates.
 *
 * index.ts fills it; render.ts draws it. Keep this file free of runtime code so
 * that both sides can import it without a cycle.
 */

/** The profiles of the `Agent` tool. */
export const PROFILE_NAMES = ["scout", "reviewer", "worker"] as const;
export type ProfileName = (typeof PROFILE_NAMES)[number];

/** Where a dispatch is in its life. */
export type AgentPhase = "queued" | "running" | "done" | "error" | "aborted";

export interface AgentToolDetails {
	profile: ProfileName;
	/** The 3-5 word label from the call. */
	description: string;
	phase: AgentPhase;
	/** `"provider/model"` of the child. Absent before the model is resolved. */
	model?: string;
	/** The child's stop reason. Absent while it runs. */
	stopReason?: string;
	/** Calls ahead of this one in the queue, while `phase` is `"queued"`. */
	queuePosition?: number;
	toolCalls: number;
	/** The last tool names the child started, oldest first, at most 5. */
	recentTools: string[];
	/**
	 * One summary line for each of the last tool calls, oldest first, at most 5:
	 * `bash: git log -5`, `edit: src/foo.ts` (tool-summary.ts). Never file contents.
	 * Absent in results that older versions saved.
	 */
	recentCalls?: string[];
	/** The tokens the child used so far. Updated during the run. */
	tokens: { input: number; output: number; total: number };
	/** The cost of the child so far, in dollars. Updated during the run. */
	cost: number;
	durationMs: number;
	error?: string;
	/** Present when the final output exceeded the inline budget. */
	truncation?: TruncationResult;
	/** Temp file holding the un-truncated final output when truncation happened. */
	fullOutputPath?: string;
	/**
	 * The child's session file. Running updates carry it as soon as the child
	 * session exists, so the user can `tail -f` it. Pi writes the file after the
	 * first message. A final result has it only when the file exists. Absent when
	 * transcripts are off.
	 */
	transcriptPath?: string;
}
