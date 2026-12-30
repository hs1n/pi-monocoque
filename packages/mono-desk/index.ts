/**
 * mono-desk — Pi extension. Registers the `desk` tool and the `/desk` command,
 * watches the decisions the foreground session raised so that an answer given
 * with `/desk` in any session starts the next turn through the turn scheduler
 * (@hs1n/mono-turn-kit), and keeps the footer
 * current with what waits for the user.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";
import type { DeskStore } from "@hs1n/mono-desk-store";
import { registerDeskCommand } from "./command.js";
import { closeDesk, getDesk, registerDeskTool, sourceFor } from "./desk.js";
import {
	notePresenceMessage,
	noteQuestion,
	QUESTION_TOOL_NAME,
	setPresenceStatus,
	startPresence,
	stopPresence,
	syncQuestionStatus,
} from "./presence.js";
import { formatOpenReminder } from "./render.js";
import { OPEN_REMINDER_MESSAGE_TYPE } from "./schema.js";
import { WRAP_MESSAGE_TYPE, watcher } from "./watcher.js";

function isTrackedRole(role: string): boolean {
	return role === "user" || role === "assistant";
}

function branchHasAssistantMessage(ctx: ExtensionContext): boolean {
	return ctx.sessionManager
		.getBranch()
		.some((entry) => entry.type === "message" && entry.message.role === "assistant");
}

function lastMessageAtFromBranch(ctx: ExtensionContext): number | undefined {
	const branch = ctx.sessionManager.getBranch();
	for (let i = branch.length - 1; i >= 0; i--) {
		const entry = branch[i];
		if (entry.type !== "message") continue;
		if (!isTrackedRole(entry.message.role)) continue;
		if (typeof entry.message.timestamp === "number" && Number.isFinite(entry.message.timestamp)) {
			return entry.message.timestamp;
		}
		const parsed = Date.parse(entry.timestamp);
		if (!Number.isNaN(parsed)) return parsed;
	}
	return undefined;
}

/** BEL: tmux marks the window, a terminal badges or bounces. It draws nothing. */
function ringBell(): void {
	process.stdout.write("\u0007");
}

/** Desk copies of a dialog are best effort: a locked file must not break the dialog. */
function guarded(write: () => void): void {
	try {
		write();
	} catch {
		// The dialog still works in this session.
	}
}

/** The folded wrap-up prompt, as the user sees it in the session. */
export const WRAP_SUMMARY = "Asked this session to record where its work stands for tomorrow.";

/** The session id of `ctx`, or "" when a stale ctx (disposal races the event) throws. */
function sessionIdOf(ctx: ExtensionContext): string {
	try {
		return ctx.sessionManager.getSessionId() ?? "";
	} catch {
		return "";
	}
}

export default function (pi: ExtensionAPI): void {
	// Sessions whose context lost its earlier turns (a compaction or a tree jump)
	// and that have not got the open-decision reminder since.
	const reminderDue = new Set<string>();
	const markReminderDue = (ctx: ExtensionContext): void => {
		const id = sessionIdOf(ctx);
		if (id) reminderDue.add(id);
	};
	registerDeskTool(pi, watcher);
	registerDeskCommand(pi);
	// The wrap-up prompt is for the agent: folded to one line until the user expands it.
	pi.registerMessageRenderer(WRAP_MESSAGE_TYPE, (_message, options, theme) => {
		if (options.expanded) return undefined;
		const box = new Box(options.outputPad, 1, (text: string) => theme.bg("customMessageBg", text));
		const line = `${theme.fg("customMessageLabel", theme.bold("[desk-wrap]"))} ${WRAP_SUMMARY} ${options.keyHint("app.tools.expand", "to expand")}`;
		box.addChild(new Text(line, 0, 0));
		return box;
	});

	pi.on("session_start", async (_event, ctx) => {
		const sessionId = ctx.sessionManager.getSessionId() ?? "";
		reminderDue.delete(sessionId);
		// Presence only with a UI: a headless run (`pi -p`) has nobody to wait for, so it stays off the desk.
		if (sessionId && ctx.hasUI) {
			startPresence({
				sessionId,
				sessionName: ctx.sessionManager.getSessionName?.(),
				cwd: ctx.cwd,
				env: process.env,
				lastMessageAt: lastMessageAtFromBranch(ctx),
				hadTurn: branchHasAssistantMessage(ctx),
				setTitle: typeof ctx.ui.setTitle === "function" ? (title) => ctx.ui.setTitle(title) : undefined,
				notify: (text) => ctx.ui.notify(text, "info"),
			});
		}
		const isIdle = typeof ctx.isIdle === "function" ? () => ctx.isIdle() : undefined;
		// The bell flags this window in tmux and badges the terminal; the TUI only, so RPC output stays clean.
		const bell = ctx.hasUI && (ctx as { mode?: string }).mode === "tui" ? ringBell : undefined;
		// The follow-ups go through the turn scheduler of this session (@hs1n/mono-turn-kit).
		await watcher.start(pi, sessionId, ctx.hasUI ? ctx.ui : undefined, isIdle, bell, ctx);
	});

	pi.on("session_compact", async (_event, ctx) => {
		markReminderDue(ctx);
	});

	pi.on("session_tree", async (_event, ctx) => {
		markReminderDue(ctx);
		if (!ctx.hasUI) return;
		notePresenceMessage(lastMessageAtFromBranch(ctx));
	});

	// The answers count as delivered only when their follow-up enters the conversation.
	pi.on("message_end", async (event) => {
		if (
			isTrackedRole(event.message.role) &&
			typeof event.message.timestamp === "number" &&
			Number.isFinite(event.message.timestamp)
		) {
			notePresenceMessage(event.message.timestamp);
		}
		await watcher.onMessageEnd(event.message);
	});

	// Idle on agent_settled, not agent_end: a retry, a compaction or a queued
	// follow-up can still run after agent_end, and other sessions would list
	// this one as waiting for the user meanwhile.
	pi.on("agent_settled", async (_event, ctx) => {
		watcher.onSettled();
		const desk = await openDeskOrUndefined(ctx);
		// The run is over: no dialog of it can still be open.
		if (desk) guarded(() => watcher.closeDialog(desk));
		setPresenceStatus(desk, "idle");
	});

	pi.on("agent_start", async (_event, ctx) => {
		setPresenceStatus(await openDeskOrUndefined(ctx), "working");
	});

	// While an ask_user_question dialog is open, the session waits for the user.
	// The watcher copies the dialog's questions to the desk from the tool's own
	// prompt event, which says whether the dialog can take an answer from there.
	pi.on("tool_execution_start", async (event, ctx) => {
		if (event.toolName !== QUESTION_TOOL_NAME) return;
		noteQuestion(event.toolCallId, true);
		syncQuestionStatus(await openDeskOrUndefined(ctx));
	});

	pi.on("tool_execution_end", async (event, ctx) => {
		if (event.toolName !== QUESTION_TOOL_NAME) return;
		noteQuestion(event.toolCallId, false);
		const desk = await openDeskOrUndefined(ctx);
		syncQuestionStatus(desk);
		if (desk) guarded(() => watcher.closeDialog(desk, event.toolCallId));
	});

	// After a compaction or a tree jump, the summary may have dropped the decisions
	// this session asked. The next run gets them once, as a hidden message. A desk
	// that cannot be read now keeps the reminder due for the next run.
	pi.on("before_agent_start", async (_event, ctx) => {
		const sessionId = sessionIdOf(ctx);
		if (!sessionId || !reminderDue.has(sessionId)) return undefined;
		const desk = await openDeskOrUndefined(ctx);
		if (!desk) return undefined;
		let text: string | undefined;
		try {
			const source = sourceFor(sessionId);
			// A goal's decision is the goal's: mono-goal reports it, as the watcher leaves it to mono-goal.
			const goals = new Set(desk.listGoalDecisionIds());
			text = formatOpenReminder(desk.listDecisions().filter((d) => d.source === source && !goals.has(d.id)));
		} catch {
			return undefined;
		}
		reminderDue.delete(sessionId);
		if (text === undefined) return undefined;
		return { message: { customType: OPEN_REMINDER_MESSAGE_TYPE, content: text, display: false } };
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		reminderDue.delete(sessionIdOf(ctx));
		const desk = await openDeskOrUndefined(ctx);
		if (desk) guarded(() => watcher.closeDialog(desk));
		watcher.stop();
		stopPresence(desk);
		await closeDesk();
	});
}

/**
 * The desk, or undefined when it cannot be opened now: presence must never fail a turn.
 * A desk file newer than this code is told to the user once per process.
 */
async function openDeskOrUndefined(ctx: ExtensionContext): Promise<DeskStore | undefined> {
	try {
		return await getDesk();
	} catch (error) {
		guarded(() => watcher.noteOpenError(error, ctx.hasUI ? ctx.ui : undefined));
		return undefined;
	}
}
