/**
 * The `details` object of an `Agent` tool result and of its progress updates.
 *
 * index.ts fills it; render.ts draws it. Keep this file free of runtime code so
 * that both sides can import it without a cycle.
 */

/** The two profiles of the `Agent` tool. */
export const PROFILE_NAMES = ["scout", "worker"] as const;
export type ProfileName = (typeof PROFILE_NAMES)[number];

/** Where a dispatch is in its life. */
export type AgentPhase = "queued" | "running" | "done" | "error" | "aborted";

export interface AgentToolDetails {
	/** Absent only when the call failed before a profile was chosen (a bad `brief` or `subagent_type`). */
	profile?: ProfileName;
	/** The brief name from the call, when it named one. */
	brief?: string;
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
	tokens: { input: number; output: number; total: number };
	cost: number;
	durationMs: number;
	error?: string;
	/** The child's session file. Absent when transcripts are off or the child wrote no message. */
	transcriptPath?: string;
}
