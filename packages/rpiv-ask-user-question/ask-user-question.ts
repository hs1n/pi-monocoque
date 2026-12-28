import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { isKeyRelease, isKeyRepeat, matchesKey, type OverlayHandle, Text, type TUI } from "@earendil-works/pi-tui";
import {
	COLLAPSE_KEY_OFF,
	formatKeySpecForDisplay,
	loadConfig,
	resolveCollapseKey,
	validateGuidanceFields,
} from "./config.js";
import {
	ASK_USER_ANSWER_EVENT,
	ASK_USER_ANSWERED_EVENT,
	ASK_USER_BLOCKED_EVENT,
	ASK_USER_PROMPT_EVENT,
	type AskUserAnsweredEventPayload,
	type AskUserBlockedEventPayload,
	type AskUserPromptEventPayload,
} from "./events.js";
// Static import is fine — rpc-fallback pulls only types + the row labels,
// none of the ~560ms TUI render graph that QuestionnaireSession lazy-loads.
import {
	mustYieldInlineSlot,
	type Presentation,
	resolvePresentation,
	STACKED_OVERLAY_PRESENTATION,
	YIELD_TO_OVERLAY,
} from "./presentation.js";
import { type DialogUI, hasDialogUI, runRpcQuestionnaire } from "./rpc-fallback.js";
import { LABELS_BY_KIND, sentinelsToAppend } from "./state/row-intent.js";
import { externalAnswerResult } from "./tool/external-answer.js";
import { normalizeQuestionParams, prepareQuestionArguments } from "./tool/normalize-params.js";
import { buildQuestionnaireResponse, buildToolResult } from "./tool/response-envelope.js";
import {
	MAX_OPTIONS,
	MAX_QUESTIONS,
	MIN_OPTIONS,
	type QuestionData,
	type QuestionnaireError,
	type QuestionnaireResult,
	QuestionOutputSchema,
	type QuestionParams,
	QuestionParamsSchema,
} from "./tool/types.js";
import { validateQuestionnaire } from "./tool/validate-questionnaire.js";
import type { WrappingSelectItem } from "./view/components/wrapping-select.js";

function emitAskUserPromptEvent(
	pi: ExtensionAPI,
	params: QuestionParams,
	call: { toolCallId: string; answerable: boolean },
): void {
	const payload: AskUserPromptEventPayload = {
		...call,
		questions: params.questions.map((q) => ({
			question: q.question,
			header: q.header,
			multiSelect: q.multiSelect ?? false,
			options: q.options.map((o) => ({
				label: o.label,
				description: o.description,
				hasPreview: typeof o.preview === "string" && o.preview.length > 0,
			})),
		})),
	};
	pi.events.emit(ASK_USER_PROMPT_EVENT, payload);
}

function emitAskUserBlockedEvent(pi: ExtensionAPI, active: boolean): void {
	const payload: AskUserBlockedEventPayload = { active };
	pi.events.emit(ASK_USER_BLOCKED_EVENT, payload);
}

/** Non-interactive host backstop (the reconciler normally strips the tool first). */
function rejectWithoutUi() {
	return buildToolResult(ERROR_NO_UI, { answers: [], cancelled: true, error: "no_ui" });
}

/** Sequential native-dialog walker for RPC hosts; brackets it with the blocked-event pair + terminal bell. */
async function runRpcPath(pi: ExtensionAPI, ui: DialogUI, typed: QuestionParams, signal?: AbortSignal) {
	emitAskUserBlockedEvent(pi, true);
	try {
		emitTerminalAttention();
		return buildQuestionnaireResponse(await runRpcQuestionnaire(ui, typed, signal), typed);
	} finally {
		emitAskUserBlockedEvent(pi, false);
	}
}

/** Canonical tool name — single source of truth shared with the reconcile module. */
export const ASK_USER_QUESTION_TOOL_NAME = "ask_user_question";

const ERROR_NO_UI = "Error: UI not available (running in non-interactive mode)";

const ERROR_NO_CUSTOM_UI =
	"Error: this client cannot render the questionnaire (custom UI is unavailable, e.g. RPC/ACP hosts such as Zed or Paseo). The user never saw the questions — do NOT treat this as a decline. Ask the questions as plain chat text instead, without using this tool.";

const ERROR_SESSION_LOAD_FAILED =
	"Error: the questionnaire UI failed to load — the host's installed dependencies were likely replaced or removed on disk while Pi was running (e.g. a package-manager install touched the store). The user never saw the questions — do NOT treat this as a decline. Ask the questions as plain chat text instead, and tell the user that restoring this tool requires repairing the install if needed and restarting Pi.";

const ERROR_STALE_MODULE_CACHE =
	"Error: the questionnaire UI cannot load — the host's module cache went stale after an earlier failed load (typically dependencies replaced on disk mid-session). This is unrecoverable within the current Pi process. The user never saw the questions — do NOT treat this as a decline. Ask the questions as plain chat text instead, and tell the user to restart Pi to restore this tool.";

/** Standard terminal bell — same byte rpiv-warp exports as OSC_TERMINATOR. */
export const BEL = "\x07";

/**
 * Emit one portable terminal attention signal without touching redirected output.
 * Writes to stdout rather than rpiv-warp's `/dev/tty` transport: the `isTTY` gate
 * both proves an interactive terminal owns the coming wait and keeps the byte out
 * of piped RPC transports (VS Code pendant, Zed) — a `/dev/tty` write would ring
 * even when the questionnaire renders in a remote host's own UI.
 */
function emitTerminalAttention(): void {
	try {
		if (process.stdout.isTTY) process.stdout.write(BEL);
	} catch {
		// Terminal attention is best effort; the questionnaire must still proceed.
	}
}

/** Delay before the background session-graph pre-warm. */
export const PREWARM_DELAY_MS = 2000;

type SessionModule = typeof import("./state/questionnaire-session.js");

type SessionRef = { current: import("./state/questionnaire-session.js").QuestionnaireSession | null };
/**
 * An answer from `rpiv:ask-user:answer`. `deliver` closes the mounted dialog
 * with it; one that arrives while no dialog is mounted waits in `answer` for
 * the next mount. `onTaken` runs only when the dialog closes with it, so the
 * sender's confirmation never covers an answer an abort then dropped.
 */
type ExternalAnswer = {
	/** The one answer accepted; later ones are ignored. */
	answer?: QuestionnaireResult;
	deliver?: (result: QuestionnaireResult) => void;
	/** Set once the dialog closed for any reason; an answer after that is not taken. */
	closed?: boolean;
	onTaken: () => void;
};
type OverlayHandleRef = { current: OverlayHandle | undefined };

type SessionLoad =
	| { ok: true; module: SessionModule }
	| { ok: false; error: Extract<QuestionnaireError, "session_load_failed" | "stale_module_cache">; message: string };

/**
 * Lazy-load the ~560ms QuestionnaireSession view/TUI render graph, guarding
 * the two failure shapes of issue #107. Pi's jiti loader registers a module in
 * its graph cache BEFORE evaluating the body and does not evict it when
 * evaluation throws (jiti 2.7.0), so one failed load — e.g. `pnpm install
 * --force` replacing the store entry mid-session — leaves every later import
 * of this specifier resolving to a namespace without the class. That state is
 * unrecoverable in-process (cache-busting specifiers fail jiti resolution);
 * both branches therefore return an LLM-facing envelope that names the restart
 * requirement instead of leaking a bare "not a constructor" TypeError.
 */
export async function loadQuestionnaireSession(): Promise<SessionLoad> {
	let mod: SessionModule;
	try {
		mod = await import("./state/questionnaire-session.js");
	} catch (e) {
		const cause = e instanceof Error ? e.message : String(e);
		return { ok: false, error: "session_load_failed", message: `${ERROR_SESSION_LOAD_FAILED} (cause: ${cause})` };
	}
	if (typeof mod.QuestionnaireSession !== "function") {
		const keys = JSON.stringify(Object.keys(mod));
		return {
			ok: false,
			error: "stale_module_cache",
			message: `${ERROR_STALE_MODULE_CACHE} (resolved namespace keys: ${keys})`,
		};
	}
	return { ok: true, module: mod };
}

/**
 * Register the raw terminal listener that toggles collapse while the overlay is hidden.
 * Returns the remover, or undefined when the key is off / the host has no raw input hook —
 * callers derive `canReopenWhileHidden` from that.
 */
function registerCollapseKeyListener(
	ctx: ExtensionContext,
	collapseKey: string,
	sessionRef: SessionRef,
	overlayHandleRef: OverlayHandleRef,
): (() => void) | undefined {
	if (collapseKey === COLLAPSE_KEY_OFF || typeof ctx.ui.onTerminalInput !== "function") return undefined;
	let hasAnnouncedHide = false;
	return ctx.ui.onTerminalInput((data) => {
		const handle = overlayHandleRef.current;
		if (!handle) return undefined;
		// Only act while the questionnaire is hidden (its handleInput is
		// unreachable) or actually focused. When some other overlay is on
		// top (another extension's overlay), leave the keystroke to that overlay instead of
		// toggling the questionnaire from underneath it.
		if (!handle.isHidden() && !handle.isFocused()) return undefined;
		if (!matchesKey(data, collapseKey as Parameters<typeof matchesKey>[1])) return undefined;
		// Kitty-protocol terminals report press, repeat, and release separately.
		// Toggle only on the initial press so a tap does not immediately reopen
		// the overlay and a held key does not toggle it repeatedly.
		if (isKeyRelease(data) || isKeyRepeat(data)) return { consume: true };
		sessionRef.current?.toggleCollapsedExternal();
		if (handle.isHidden() && !hasAnnouncedHide) {
			hasAnnouncedHide = true;
			ctx.ui.notify?.(`ask_user_question hidden — press ${formatKeySpecForDisplay(collapseKey)} to reopen`, "info");
		}
		return { consume: true };
	});
}

/**
 * Build the `ctx.ui.custom` component factory: constructs the session (capturing it in
 * `sessionRef`) and exposes its component. `editInput` keeps its two dynamic imports —
 * they must stay lazy per-invocation.
 */
function makeSessionFactory(config: {
	ctx: ExtensionContext;
	typed: QuestionParams;
	itemsByTab: WrappingSelectItem[][];
	collapseKey: string;
	canReopenWhileHidden: boolean;
	presentation: Presentation;
	sessionRef: SessionRef;
	Session: SessionModule["QuestionnaireSession"];
	signal?: AbortSignal;
	external?: ExternalAnswer;
}) {
	const {
		ctx,
		typed,
		itemsByTab,
		collapseKey,
		canReopenWhileHidden,
		presentation,
		sessionRef,
		Session,
		signal,
		external,
	} = config;
	return (
		tui: TUI,
		theme: Theme,
		keybindings: import("./state/questionnaire-session.js").QuestionnaireSessionConfig["keybindings"],
		hostDone: (result: QuestionnaireResult) => void,
	): import("./state/questionnaire-session.js").QuestionnaireSessionComponent => {
		// Resolve once: by the user, or as a cancel when the run is aborted (Pi's
		// custom() takes no signal, so an abort would otherwise wait for the user).
		let finished = false;
		const onAbort = () => done({ answers: [], cancelled: true });
		const done = (result: QuestionnaireResult): void => {
			if (finished) return;
			finished = true;
			signal?.removeEventListener("abort", onAbort);
			// A remount (yield to an overlay) takes the next external answer.
			if (external?.deliver === done) external.deliver = undefined;
			if (external && result !== YIELD_TO_OVERLAY) external.closed = true;
			if (external?.answer !== undefined && result === external.answer) external.onTaken();
			hostDone(result);
		};
		if (signal?.aborted) {
			done({ answers: [], cancelled: true });
			return INERT_COMPONENT;
		}
		if (external?.answer) {
			done(external.answer);
			return INERT_COMPONENT;
		}
		if (external) external.deliver = done;
		signal?.addEventListener("abort", onAbort, { once: true });
		// The factory runs at mount time — the first point the TUI is reachable — so this is
		// where an inline mount notices an overlay already on screen and gives the slot up.
		if (!presentation.overlay && mustYieldInlineSlot(tui)) {
			done(YIELD_TO_OVERLAY);
			return INERT_COMPONENT;
		}
		const session = new Session({
			tui,
			theme,
			params: typed,
			itemsByTab,
			done,
			keybindings,
			editInput: async (value) => {
				try {
					const [{ SettingsManager }, { editWithExternalEditor }] = await Promise.all([
						import("@earendil-works/pi-coding-agent"),
						import("./state/external-editor.js"),
					]);
					const editorCommand = SettingsManager.create(ctx.cwd, undefined, {
						projectTrusted: ctx.isProjectTrusted(),
					}).getExternalEditorCommand();
					if (!editorCommand) throw new Error("No external editor command is configured");
					return await editWithExternalEditor(tui, editorCommand, value);
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.ui.notify(`External editor failed: ${message}`, "error");
					return undefined;
				}
			},
			collapseKey,
			canReopenWhileHidden,
			rowBudget: presentation.rowBudget,
		});
		sessionRef.current = session;
		return session.component;
	};
}

/** Stand-in returned by a mount that resolved before mounting (Pi discards it unmounted). */
const INERT_COMPONENT: import("./state/questionnaire-session.js").QuestionnaireSessionComponent = {
	render: () => [],
	invalidate: () => {},
	handleInput: () => {},
};

/**
 * One `ctx.ui.custom` mount under `presentation`. The overlay additionally gets its handle
 * captured (so collapse can `setHidden()`) and a raw terminal listener for the collapse key,
 * which stays reachable while the overlay is hidden (pi-tui routes no input to a hidden
 * overlay's `component.handleInput`). Inline has no handle to hide and keeps focus while
 * collapsed, so it needs no listener.
 */
async function mountQuestionnaire(config: {
	ctx: ExtensionContext;
	typed: QuestionParams;
	itemsByTab: WrappingSelectItem[][];
	collapseKey: string;
	presentation: Presentation;
	Session: SessionModule["QuestionnaireSession"];
	signal?: AbortSignal;
	external?: ExternalAnswer;
}): Promise<QuestionnaireResult | undefined> {
	const { ctx, collapseKey, presentation } = config;
	const sessionRef: SessionRef = { current: null };
	const overlayHandleRef: OverlayHandleRef = { current: undefined };
	const removeOverlayInputListener = presentation.hideOnCollapse
		? registerCollapseKeyListener(ctx, collapseKey, sessionRef, overlayHandleRef)
		: undefined;
	// Hiding the overlay is only reversible through the raw listener above, so the session
	// may emit `setHidden` only when it was actually registered; otherwise collapse falls
	// back to the visible one-line row.
	const canReopenWhileHidden = removeOverlayInputListener !== undefined;
	// Tell the terminal (OSC 7501) and agent dashboards that Pi waits for the
	// user, as Pi's own select/input dialogs do.
	const blocked = { kind: "question" as const, message: firstLine(config.typed.questions[0]?.question ?? "") };
	try {
		return await ctx.ui.custom<QuestionnaireResult>(
			makeSessionFactory({ ...config, canReopenWhileHidden, sessionRef }),
			presentation.overlay
				? {
						overlay: true,
						overlayOptions: {
							anchor: "bottom-center",
							width: "100%",
							maxHeight: "100%",
							margin: { left: 0, right: 0, bottom: 0 },
						},
						onHandle: (handle) => {
							overlayHandleRef.current = handle;
							sessionRef.current?.setOverlayHandle(handle);
						},
						blocked,
					}
				: { overlay: false, blocked },
		);
	} finally {
		removeOverlayInputListener?.();
	}
}

/** The first line of `text`, at most 200 characters. */
function firstLine(text: string): string {
	const line = text.split("\n", 1)[0].trim();
	return line.length > 200 ? `${line.slice(0, 199)}…` : line;
}

/**
 * A TUI questionnaire ALWAYS resolves a QuestionnaireResult (cancel included), so
 * `undefined` uniquely means "host cannot render", never "user declined". RPC builds
 * that predate ctx.mode land here: run the dialog walker when the host has the
 * primitives; otherwise tell the model the user never saw the questions.
 */
async function resolveUndefinedResult(ctx: ExtensionContext, typed: QuestionParams, signal?: AbortSignal) {
	if (hasDialogUI(ctx.ui)) {
		return buildQuestionnaireResponse(await runRpcQuestionnaire(ctx.ui, typed, signal), typed);
	}
	return buildToolResult(ERROR_NO_CUSTOM_UI, { answers: [], cancelled: true, error: "no_custom_ui" });
}

/**
 * Pre-warm the lazy session graph once startup settles (#107). A graph
 * evaluated while the paths Pi resolved at boot still exist stays in memory
 * for the process lifetime, so later on-disk dependency churn (e.g. `pnpm
 * install --force` replacing the store mid-session) can no longer poison
 * jiti's graph cache. Swallowed failure is safe: the first real call
 * re-imports and surfaces it through loadQuestionnaireSession's structured
 * envelope. unref keeps the timer from holding a non-TUI embedder's process
 * open.
 */
function prewarmSessionGraph(): void {
	const timer = setTimeout(() => void loadQuestionnaireSession().catch(() => undefined), PREWARM_DELAY_MS);
	timer.unref?.();
}

export function buildItemsForQuestion(question: QuestionData): WrappingSelectItem[] {
	const items: WrappingSelectItem[] = question.options.map((o) => ({
		kind: "option",
		label: o.label,
		description: o.description,
	}));
	for (const kind of sentinelsToAppend(question)) {
		items.push({ kind, label: LABELS_BY_KIND[kind] });
	}
	return items;
}

export const DEFAULT_PROMPT_SNIPPET = `Ask the user up to ${MAX_QUESTIONS} structured questions (${MIN_OPTIONS}-${MAX_OPTIONS} options each) when requirements are ambiguous`;
export const DEFAULT_PROMPT_GUIDELINES: string[] = [
	`Use ask_user_question whenever the user's request is underspecified and you cannot proceed without concrete decisions — you can ask up to ${MAX_QUESTIONS} questions per invocation.`,
	`Each question MUST have ${MIN_OPTIONS}-${MAX_OPTIONS} options. Every option requires a concise label (1-5 words) and a description explaining what the choice means or its trade-offs. The user can additionally type a custom answer via the automatically appended "Type something." row on every question, or press Esc to abandon the questionnaire. Do NOT author "Other" or "Type something." labels yourself — reserved labels are rejected at runtime.`,
	`Set multiSelect: true when multiple answers are valid. Provide an options[].preview markdown string when an option benefits from richer side-by-side context (mockups, code snippets, diagrams, configs) — single-select only. The "Type something." row is appended to every question; in preview mode it expands to the full pane width while typing so the custom answer is not cramped into the narrow options column. If you recommend a specific option, make that the first option and append "(Recommended)" to its label.`,
	"Do not stack multiple ask_user_question calls back-to-back — group all clarifying questions into one invocation.",
];

export const DEFAULT_TOOL_DESCRIPTION = `Ask the user one or more structured questions during execution. Use when you need to:
1. Gather user preferences or requirements
2. Clarify ambiguous instructions
3. Get decisions on implementation choices as you work
4. Offer choices to the user about what direction to take

Usage notes:
- Users can type a custom answer via the automatically appended "Type something." row on every question or press Esc to abandon the questionnaire. Do NOT author "Other" or "Type something." labels yourself — reserved labels are rejected at runtime.
- Use multiSelect: true when multiple answers are valid. The "Type something." row is available on every question, including when options carry a \`preview\`; in preview mode it expands to the full pane width while typing so the custom answer is not cramped into the narrow options column.
- If you recommend a specific option, make that the first option in the list and add "(Recommended)" at the end of the label.

Preview feature:
Use the optional \`preview\` field on options when presenting concrete artifacts that users need to visually compare:
- ASCII mockups of UI layouts or components
- Code snippets showing different implementations
- Diagram variations
- Configuration examples

Preview content is rendered as markdown in a monospace box. Multi-line text with newlines is supported. When any option has a preview, the UI switches to a side-by-side layout with a vertical option list on the left and preview on the right. Do not use previews for simple preference questions where labels and descriptions suffice. Note: previews are only supported for single-select questions (not multiSelect).`;

export function registerAskUserQuestionTool(pi: ExtensionAPI): void {
	const guidance = validateGuidanceFields(loadConfig().guidance);
	pi.registerTool<typeof QuestionParamsSchema, QuestionnaireResult>({
		name: ASK_USER_QUESTION_TOOL_NAME,
		label: "Ask User Question",
		description: guidance.description ?? DEFAULT_TOOL_DESCRIPTION,
		promptSnippet: guidance.promptSnippet ?? DEFAULT_PROMPT_SNIPPET,
		promptGuidelines: guidance.promptGuidelines ?? DEFAULT_PROMPT_GUIDELINES,
		annotations: { readOnlyHint: true, openWorldHint: false },
		outputSchema: QuestionOutputSchema,
		parameters: QuestionParamsSchema,
		// Undo double-encoded nested arguments before Pi validates them (#244).
		prepareArguments: prepareQuestionArguments,

		// An abort of the run closes the dialog as a cancel: the RPC host's dialogs
		// take the signal, the TUI session resolves cancelled. _onUpdate is unused:
		// the questionnaire does not stream partial results.
		async execute(toolCallId, params, signal, _onUpdate, ctx) {
			// Line-terminator normalization runs once here, ahead of validation, so
			// every downstream consumer — validator, TUI, RPC walker, envelope, prompt
			// event — sees the same clean text (#192).
			const typed = normalizeQuestionParams(params as unknown as QuestionParams);
			if (!ctx.hasUI) return rejectWithoutUi();

			const validation = validateQuestionnaire(typed);
			if (!validation.ok) {
				return buildToolResult(validation.message, {
					answers: [],
					cancelled: true,
					error: validation.error,
				});
			}

			// Emit event for external listeners (e.g., notification plugins). Only the
			// TUI questionnaire below listens for an answer from another extension.
			const rpc = (ctx as { mode?: string }).mode === "rpc" && hasDialogUI(ctx.ui);
			emitAskUserPromptEvent(pi, typed, { toolCallId, answerable: !rpc });

			// RPC hosts (VSCode pendant, ACP clients like Zed/Paseo — issue #78):
			// ui.custom() cannot render there, but the select/input dialog
			// sub-protocol works. Hosts that advertise ctx.mode (pi ≥0.79) route to
			// the sequential dialog walker up front, skipping the TUI render-graph
			// import entirely; RPC builds that predate ctx.mode are caught by the
			// custom()-resolved-undefined backstop below. See ./rpc-fallback.ts.
			if (rpc) {
				return runRpcPath(pi, ctx.ui, typed, signal);
			}

			const itemsByTab: WrappingSelectItem[][] = typed.questions.map((q) => buildItemsForQuestion(q));

			// Lazy — QuestionnaireSession pulls the ~560ms view/TUI render graph;
			// load it only when the tool runs, not at extension registration.
			const sessionLoad = await loadQuestionnaireSession();
			if (!sessionLoad.ok) {
				return buildToolResult(sessionLoad.message, { answers: [], cancelled: true, error: sessionLoad.error });
			}
			const { QuestionnaireSession } = sessionLoad.module;
			// Resolve the collapse/expand key spec from config. Default is `ctrl+]`; users
			// with non-US layouts (e.g. Latin American, where `]` is shifted) can override
			// via the `collapseKey` config field. `resolveCollapseKey` also accepts the
			// sentinel value `"off"` to disable the shortcut entirely.
			const collapseKey = resolveCollapseKey(loadConfig());
			// Pi's editor slot (#253); the overlay only while another questionnaire holds the slot,
			// or stacked when another overlay is already on screen (see below).
			let presentation = resolvePresentation();
			// Another extension may answer for the user while the dialog waits.
			const external: ExternalAnswer = {
				onTaken: () => {
					const taken: AskUserAnsweredEventPayload = { toolCallId };
					pi.events.emit(ASK_USER_ANSWERED_EVENT, taken);
				},
			};
			let stopListening: (() => void) | undefined;
			const mount = (p: Presentation) =>
				mountQuestionnaire({
					ctx,
					typed,
					itemsByTab,
					collapseKey,
					presentation: p,
					Session: QuestionnaireSession,
					signal,
					external,
				});

			emitAskUserBlockedEvent(pi, true);
			try {
				stopListening = pi.events.on(ASK_USER_ANSWER_EVENT, (data) => {
					const answer = externalAnswerResult(data, toolCallId, typed);
					// After the user answered in the dialog, an answer from elsewhere is not taken.
					if (!answer || external.answer || external.closed) return;
					external.answer = answer;
					external.deliver?.(answer);
				});
				emitTerminalAttention();
				let result = await mount(presentation);
				if (result === YIELD_TO_OVERLAY) {
					// Another overlay was on screen: stack on top of it instead (see mustYieldInlineSlot).
					presentation.release?.();
					presentation = STACKED_OVERLAY_PRESENTATION;
					result = await mount(presentation);
				}

				if (result === undefined) {
					return resolveUndefinedResult(ctx, typed, signal);
				}

				return buildQuestionnaireResponse(result, typed);
			} finally {
				stopListening?.();
				presentation.release?.();
				emitAskUserBlockedEvent(pi, false);
			}
		},

		renderCall(args, theme, _context) {
			let text = theme.fg("toolTitle", theme.bold("AskUser "));
			const first = args.questions[0]?.question;
			if (first) text += theme.fg("accent", first.split("\n")[0] ?? first);
			return new Text(text, 0, 0);
		},

		renderResult(result, { expanded }, theme, context) {
			const details = result.details;
			const part = result.content.find((entry) => entry.type === "text");
			const first = part && "text" in part ? part.text : "";
			if (result.isError === true || context?.isError === true || details?.error !== undefined) {
				return new Text(
					theme.fg("error", `✗ ${first.split("\n")[0] ?? details?.error ?? "Question failed"}`),
					0,
					0,
				);
			}
			if (details?.cancelled) {
				return new Text(theme.fg("muted", "Declined"), 0, 0);
			}
			const count = details?.answers.length ?? 0;
			let text = theme.fg("success", `✓ ${count} answer${count === 1 ? "" : "s"}`);
			if (expanded && first) {
				for (const line of first.split("\n").slice(0, 15)) {
					text += `\n  ${theme.fg("dim", line)}`;
				}
			}
			return new Text(text, 0, 0);
		},
	});

	prewarmSessionGraph();
}

export { buildQuestionnaireResponse, buildToolResult };
