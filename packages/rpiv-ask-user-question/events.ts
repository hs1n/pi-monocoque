/**
 * Public event contract for @hs1n/rpiv-ask-user-question.
 *
 * STABILITY POLICY — applies to every event in the `rpiv:*` namespace.
 *
 *   1. Channel names are immutable. Once shipped, never rename.
 *   2. Payload changes are append-only. Listeners MUST tolerate unknown
 *      fields. New fields ship as optional (`?:`).
 *   3. Breaking changes (rename, retype, remove a field; change emission
 *      semantics) require a NEW channel, e.g. `rpiv:ask-user:prompt.v2`,
 *      with dual-emit during a deprecation window.
 *   4. No `version` field inside payloads. Version via channel name only.
 *   5. Payloads must be JSON-safe: primitives, arrays, plain objects.
 *      No Set/Map/Date/class instances — payloads must survive JSON
 *      serialization when listeners forward them across process or
 *      network boundaries.
 *
 * Naming: `rpiv:<package-or-tool>:<phase>`, lowercase, hyphen-separated.
 * Aligns with Pi's `"my-extension:status"` example and UniPi's `unipi:*`.
 */

export const ASK_USER_PROMPT_EVENT = "rpiv:ask-user:prompt" as const;

export interface AskUserPromptEventPayload {
	questions: ReadonlyArray<AskUserPromptQuestion>;
	/** The tool call, the key `rpiv:ask-user:answer` takes. */
	toolCallId?: string;
	/** True when this dialog listens for `rpiv:ask-user:answer` (a TUI questionnaire). */
	answerable?: boolean;
}

/**
 * Emitted while the questionnaire is awaiting user input (TUI `ui.custom` and
 * RPC dialog walker). Cleared with `{ active: false }` in `finally` so listeners
 * can distinguish blocked-on-human from working.
 */
export const ASK_USER_BLOCKED_EVENT = "rpiv:ask-user:blocked" as const;

export interface AskUserBlockedEventPayload {
	/** True while input is awaited; false when the wait ends (answer, cancel, or error). */
	active: boolean;
}

export interface AskUserPromptQuestion {
	/**
	 * The full question text as the agent authored it, with line terminators
	 * normalized at tool entry (`\r\n` → `\n`, lone `\r` removed — #192). The
	 * same normalization applies to `header` and every option field below.
	 */
	question: string;
	/** The short chip/tag shown next to the question. */
	header: string;
	/** True iff the user may pick multiple options. Normalized from optional. */
	multiSelect: boolean;
	options: ReadonlyArray<AskUserPromptOption>;
}

export interface AskUserPromptOption {
	label: string;
	description: string;
	/** True iff the option carries rich preview content (content not shipped). */
	hasPreview: boolean;
}

/**
 * Listened for while a TUI questionnaire waits: another extension in the same
 * process answers it, for example from a decision board where the user answered
 * the same questions. Matched by `toolCallId`; it takes effect only when it
 * answers every question, and only once. The dialog then closes and the agent
 * gets the answers as from the dialog, marked with `via`. RPC hosts ignore it.
 */
export const ASK_USER_ANSWER_EVENT = "rpiv:ask-user:answer" as const;

export interface AskUserAnswerEventPayload {
	/** The `ask_user_question` tool call to answer. */
	toolCallId: string;
	/** One per question. `answer` is an option label, or free text for anything else. */
	answers: ReadonlyArray<{ questionIndex: number; answer: string }>;
	/** Where the user answered, shown to the agent, e.g. `the user's desk (/desk)`. */
	via?: string;
}

/**
 * Emitted once when the dialog of `toolCallId` closed with the answers of an
 * `rpiv:ask-user:answer`, so the agent gets them. No event means they were not
 * taken (not complete, not this call, no dialog waiting, or the run was aborted
 * first), so the sender can tell the user to answer in the dialog instead.
 */
export const ASK_USER_ANSWERED_EVENT = "rpiv:ask-user:answered" as const;

export interface AskUserAnsweredEventPayload {
	toolCallId: string;
}
