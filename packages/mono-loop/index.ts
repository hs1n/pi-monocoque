/**
 * mono-loop — Pi extension. `/loop` holds a timer. When the timer fires, it
 * asks the turn scheduler (@hs1n/mono-turn-kit) for one new turn with the
 * user's prompt. The scheduler sends it when the agent is idle. The next
 * timer starts when that turn's own run settles, so two loop runs never
 * overlap. The loop counts turns, time, failed runs and spend, and it stops
 * at its limits. It does not judge, plan or dispatch.
 *
 * Without an interval the loop is self-paced: the model picks the next delay
 * with the `loop_next` tool, which is active only while such a loop runs.
 *
 * The state is in memory, for this session only. `session_shutdown` stops
 * the loop, and nothing restores it.
 */

import { statSync } from "node:fs";
import type { AgentToolResult, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { costSince } from "@hs1n/mono-sidecall";
import { KEEP_DUE, stateNote, type TurnScheduler, turnScheduler } from "@hs1n/mono-turn-kit";
import { Type } from "typebox";
import { type LoopLimits, loadLoopConfig, malformedConfigWarning } from "./config.js";
import { clockTime, formatDelay, parseLoopCommand } from "./parse.js";
import {
	clampNextSeconds,
	LOOP_MESSAGE_TYPE,
	LOOP_NEXT_TOOL,
	MAX_NEXT_SECONDS,
	MIN_NEXT_SECONDS,
	type NextRequest,
	nextSelfPacedDelay,
	reminderText,
	SUPERSEDED_TEXT,
	turnContent,
} from "./turn.js";

export { DEFAULT_LIMITS } from "./config.js";
export { LOOP_MESSAGE_TYPE, LOOP_NEXT_TOOL } from "./turn.js";

export const LOOP_COMMAND = "loop";
export const STATUS_KEY = "mono-loop";

/**
 * A sent turn whose run did not start after this time, while the agent is
 * idle, counts as a failed run. Other settle handlers, such as a goal check,
 * can delay the start. Thus a turn that starts later is still accepted, and
 * its failure is taken back.
 */
export const START_TIMEOUT_MS = 120_000;

/** How often the loop checks if the scheduler sent its waiting turn. The watchdog starts at the send. */
export const SEND_POLL_MS = 1_000;

/** The key of the loop's request to the turn scheduler: at most one loop turn waits. */
export const LOOP_REQUEST_KEY = "loop";

/** How often the status line updates its "next" time. */
export const STATUS_REFRESH_MS = 30_000;

export const PAUSED_NOTICE = "Loop paused. /loop resume to go on, /loop off to stop.";

interface Loop {
	id: number;
	prompt: string;
	/** Absent for a self-paced loop. */
	intervalSeconds?: number;
	limits: LoopLimits;
	startedAt: number;
	/** The loop turns sent. */
	turns: number;
	/** The failed loop runs in a row. */
	failures: number;
	paused: boolean;
	/** A turn is due and waits for an idle agent. */
	due: boolean;
	/** A turn was requested from the scheduler (it waits there, or it was sent), and no run took it yet. */
	awaitingStart: boolean;
	/** `before_agent_start` took the sent turn; `agent_start` did not come yet. */
	claimed: boolean;
	/** The run of a loop turn started and has not settled. */
	running: boolean;
	/** The start watchdog counted the last sent turn as a failed run. */
	watchdogFailed: boolean;
	/** The newest `agent_end` of the running loop run ended with an error. */
	runError: boolean;
	/** A compaction failed inside the running loop run, and no later compaction succeeded. */
	compactFailed: boolean;
	/** A compaction dropped context, and no run after it got the loop reminder. */
	reminderDue: boolean;
	/** The fire time of the timer. */
	nextAt?: number;
	timer?: ReturnType<typeof setTimeout>;
	startTimer?: ReturnType<typeof setTimeout>;
	/** The scheduler handle of the last request: an end or a pause cancels through it. */
	scheduler?: TurnScheduler;
	/** The last `loop_next` call of the running loop run. */
	request?: NextRequest;
	noopStreak: number;
	/** The last self-paced run did not call `loop_next`: the next turn tells the model. */
	missed: boolean;
}

function notify(ctx: ExtensionContext | undefined, message: string, type: "info" | "warning" | "error" = "info"): void {
	try {
		ctx?.ui?.notify(message, type);
	} catch {
		// best effort: a failed notice must never break the session
	}
}

function hasInteractiveUI(ctx: ExtensionContext): boolean {
	try {
		if (!ctx.hasUI) return false;
		return ctx.mode === undefined || ctx.mode === "tui";
	} catch {
		return false;
	}
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function unref(timer: ReturnType<typeof setTimeout>): ReturnType<typeof setTimeout> {
	(timer as { unref?: () => void }).unref?.();
	return timer;
}

function formatUsd(value: number): string {
	return `$${value
		.toFixed(value < 1 ? 4 : 2)
		.replace(/0+$/, "")
		.replace(/\.$/, "")}`;
}

/** The last assistant message of `messages` ended with an error. */
function endedWithError(messages: readonly unknown[]): boolean {
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i] as { role?: unknown; stopReason?: unknown } | undefined;
		if (message?.role === "assistant") return message.stopReason === "error";
	}
	return false;
}

const LoopNextParams = Type.Object({
	delaySeconds: Type.Number({
		description: `Seconds to wait after this run settles before the next loop turn. Clamped to ${MIN_NEXT_SECONDS}..${MAX_NEXT_SECONDS}.`,
	}),
	reason: Type.String({ description: "One short line: why this delay, or why the loop stops." }),
	stop: Type.Optional(
		Type.Boolean({ description: "True ends the loop after this run. The reason goes to the user." }),
	),
	noop: Type.Optional(
		Type.Boolean({ description: "True when nothing changed since the last turn. Three in a row double the delay." }),
	),
});

const LoopNextOutput = Type.Object({
	delaySeconds: Type.Optional(Type.Number({ description: "The clamped delay that the loop recorded." })),
	stop: Type.Optional(Type.Boolean({ description: "True when the loop stops after this run." })),
	noop: Type.Optional(Type.Boolean({ description: "True when the turn was marked as a noop." })),
	error: Type.Optional(Type.String({ description: "Why the call had no effect." })),
});

interface LoopNextDetails {
	delaySeconds?: number;
	stop?: boolean;
	noop?: boolean;
	error?: string;
}

function toolResult(text: string, details: LoopNextDetails, isError = false): AgentToolResult<LoopNextDetails> {
	const result: AgentToolResult<LoopNextDetails> = {
		content: [{ type: "text", text }],
		details,
		structuredContent: JSON.parse(JSON.stringify(details)),
	};
	if (isError) result.isError = true;
	return result;
}

export default function monoLoop(pi: ExtensionAPI): void {
	let loop: Loop | null = null;
	let ctxRef: ExtensionContext | undefined;
	/** A run started (`agent_start`) and did not settle yet. Only a started run is sure to settle. */
	let runOpen = false;
	let loopSeq = 0;
	/** Changes at each session start and shutdown: a `/loop` that awaited a dialog checks it. */
	let sessionEpoch = 0;
	let statusTimer: ReturnType<typeof setInterval> | undefined;
	/** `path@mtime` of each malformed config file already warned about. */
	const warned = new Set<string>();

	const remember = (ctx: ExtensionContext | undefined) => {
		if (ctx) ctxRef = ctx;
	};

	const setToolActive = (active: boolean) => {
		try {
			const current = pi.getActiveTools();
			const has = current.includes(LOOP_NEXT_TOOL);
			if (active && !has) pi.setActiveTools([...current, LOOP_NEXT_TOOL]);
			if (!active && has) pi.setActiveTools(current.filter((name) => name !== LOOP_NEXT_TOOL));
		} catch {
			// best effort: the tool refuses a call outside a self-paced loop anyway
		}
	};

	const statusText = (current: Loop): string => {
		const label = `loop #${sentTurns(current)}`;
		if (current.paused) return `${label} · paused`;
		if (current.due || queued(current)) return `${label} · waiting`;
		if (current.running || current.claimed || current.awaitingStart) return `${label} · running`;
		if (current.nextAt !== undefined) return `${label} · next ${formatDelay((current.nextAt - Date.now()) / 1000)}`;
		return label;
	};

	/** The loop's request waits in the scheduler: it was not sent yet. */
	const queued = (current: Loop): boolean => {
		try {
			return (
				current.awaitingStart &&
				(current.scheduler?.pending().some((r) => r.source === "loop" && r.key === LOOP_REQUEST_KEY) ?? false)
			);
		} catch {
			return false;
		}
	};

	/** The loop turns sent: the count goes up at the request, and a waiting request is not sent yet. */
	const sentTurns = (current: Loop): number => current.turns - (queued(current) ? 1 : 0);

	const cancelRequest = (current: Loop) => {
		try {
			current.scheduler?.cancel("loop", LOOP_REQUEST_KEY);
		} catch {
			// best effort: a stale handle does nothing
		}
	};

	const showStatus = () => {
		try {
			ctxRef?.ui?.setStatus(STATUS_KEY, loop ? statusText(loop) : undefined);
		} catch {
			// best effort
		}
	};

	const spent = (current: Loop, ctx: ExtensionContext | undefined): number => {
		try {
			const entries = ctx?.sessionManager.getEntries() ?? [];
			return costSince(entries, new Date(current.startedAt).toISOString()).cost;
		} catch {
			return 0;
		}
	};

	const deadline = (current: Loop) => current.startedAt + current.limits.maxDurationHours * 3_600_000;

	const timeStop = (current: Loop) => {
		const hours = current.limits.maxDurationHours;
		return `Loop stopped: it ran for ${hours} h (maxDurationHours ${hours}). Run /loop again to start a new loop.`;
	};

	/** The notice of the first limit that holds, or undefined. */
	const limitStop = (current: Loop, ctx: ExtensionContext | undefined): string | undefined => {
		const again = "Run /loop again to start a new loop.";
		const { maxTurns, maxCostUsd, maxFailures } = current.limits;
		if (current.failures >= maxFailures) {
			return `Loop stopped: ${current.failures} loop runs in a row failed (maxFailures ${maxFailures}). ${again}`;
		}
		if (current.turns >= maxTurns) {
			return `Loop stopped: it sent ${current.turns} turns (maxTurns ${maxTurns}). ${again}`;
		}
		if (Date.now() >= deadline(current)) return timeStop(current);
		const cost = spent(current, ctx);
		if (cost >= maxCostUsd) {
			return `Loop stopped: the session spent ${formatUsd(cost)} since /loop (maxCostUsd ${maxCostUsd}). ${again}`;
		}
		return undefined;
	};

	const clearTimers = (current: Loop) => {
		if (current.timer) clearTimeout(current.timer);
		if (current.startTimer) clearTimeout(current.startTimer);
		current.timer = undefined;
		current.startTimer = undefined;
		current.nextAt = undefined;
	};

	/** End the loop. The current run continues. */
	const end = (message?: string, type: "info" | "warning" = "info") => {
		if (!loop) return;
		clearTimers(loop);
		cancelRequest(loop);
		loop = null;
		if (statusTimer) clearInterval(statusTimer);
		statusTimer = undefined;
		setToolActive(false);
		showStatus();
		if (message) notify(ctxRef, message, type);
	};

	const startTimeout = (current: Loop) => {
		current.startTimer = unref(
			setTimeout(() => {
				try {
					if (loop !== current || !(current.awaitingStart || current.claimed)) return;
					current.startTimer = undefined;
					if (runOpen || !ctxRef?.isIdle()) {
						startTimeout(current);
						return;
					}
					// No run took the turn, or it failed before it started: count a failed run.
					current.awaitingStart = false;
					current.claimed = false;
					current.failures += 1;
					current.watchdogFailed = true;
					afterRun(current, false);
				} catch {
					// a stale context must not throw out of a timer
				}
			}, START_TIMEOUT_MS),
		);
	};

	/**
	 * Wait while the requested turn is in the scheduler's queue, behind other turns or at its
	 * budget: that is not a failed run. When the scheduler sent it, start the watchdog. When the
	 * request is gone after the deadline, the scheduler dropped it at its expiry: stop on time.
	 */
	const awaitSend = (current: Loop) => {
		current.startTimer = unref(
			setTimeout(() => {
				try {
					if (loop !== current || !(current.awaitingStart || current.claimed)) return;
					current.startTimer = undefined;
					if (queued(current)) {
						awaitSend(current);
						return;
					}
					if (current.awaitingStart && Date.now() >= deadline(current)) {
						end(timeStop(current), "warning");
						return;
					}
					startTimeout(current);
					showStatus();
				} catch {
					// a stale context must not throw out of a timer
				}
			}, SEND_POLL_MS),
		);
	};

	/**
	 * Ask the turn scheduler for the due turn. The scheduler sends it when the agent is idle,
	 * no message is pending and no other automatic turn of this settled run went first.
	 */
	const trySend = () => {
		const current = loop;
		const ctx = ctxRef;
		if (!current || !ctx || !current.due || current.paused) return;
		if (current.awaitingStart || current.claimed || current.running) return;
		const stop = limitStop(current, ctx);
		if (stop) {
			end(stop, "warning");
			return;
		}
		current.due = false;
		current.turns += 1;
		const content = turnContent({
			prompt: current.prompt,
			turn: current.turns,
			maxTurns: current.limits.maxTurns,
			startedAt: current.startedAt,
			selfPaced: current.intervalSeconds === undefined,
			missed: current.missed,
		});
		current.missed = false;
		current.awaitingStart = true;
		current.watchdogFailed = false;
		try {
			current.scheduler = turnScheduler(pi, ctx);
			current.scheduler.request({
				source: "loop",
				key: LOOP_REQUEST_KEY,
				message: {
					customType: LOOP_MESSAGE_TYPE,
					content,
					display: true,
					details: { loopId: current.id, turn: current.turns },
				},
				expiresAt: deadline(current),
			});
		} catch (error) {
			current.awaitingStart = false;
			end(`Loop stopped: the turn could not be requested: ${errorText(error)}`, "warning");
			return;
		}
		awaitSend(current);
		showStatus();
	};

	/** The limits that can change while a loop turn waits in the scheduler: the time and the spend. */
	const waitingStop = (current: Loop): string | undefined => {
		if (Date.now() >= deadline(current)) return timeStop(current);
		const cost = spent(current, ctxRef);
		if (cost >= current.limits.maxCostUsd) {
			return `Loop stopped: the session spent ${formatUsd(cost)} since /loop (maxCostUsd ${current.limits.maxCostUsd}). Run /loop again to start a new loop.`;
		}
		return undefined;
	};

	/** End the loop when a time or spend limit holds while its turn waits in the scheduler. */
	const stopWaiting = (current: Loop) => {
		if (!queued(current)) return;
		const stop = waitingStop(current);
		if (stop) end(stop, "warning");
	};

	const fire = (current: Loop) => {
		if (loop !== current) return;
		clearTimers(current);
		current.due = true;
		trySend();
		showStatus();
	};

	const schedule = (current: Loop, seconds: number) => {
		clearTimers(current);
		const left = deadline(current) - Date.now();
		// The deadline comes first: this timer ends the loop, and sends nothing.
		const atDeadline = left < seconds * 1000;
		const ms = Math.max(0, Math.min(seconds * 1000, left));
		current.nextAt = Date.now() + ms;
		current.timer = unref(
			setTimeout(() => {
				try {
					if (loop !== current) return;
					current.timer = undefined;
					const stop = atDeadline ? timeStop(current) : limitStop(current, ctxRef);
					if (stop) end(stop, "warning");
					else fire(current);
				} catch {
					// a stale context must not throw out of a timer
				}
			}, ms),
		);
		showStatus();
	};

	/** A loop run is over: count it, stop at a limit, pause on an abort, or start the next timer. */
	const afterRun = (current: Loop, aborted: boolean) => {
		const stop = limitStop(current, ctxRef);
		if (stop) {
			end(stop, "warning");
			return;
		}
		if (aborted) {
			current.paused = true;
			clearTimers(current);
			cancelRequest(current);
			current.due = false;
			showStatus();
			notify(ctxRef, PAUSED_NOTICE, "warning");
			return;
		}
		if (current.intervalSeconds !== undefined) {
			schedule(current, current.intervalSeconds);
			return;
		}
		const request = current.request;
		current.request = undefined;
		if (request?.stop) {
			end(`Loop stopped by the model: ${request.reason || "no reason given"}`);
			return;
		}
		const next = nextSelfPacedDelay(request, current.noopStreak);
		current.noopStreak = next.noopStreak;
		current.missed = next.missed;
		schedule(current, next.delaySeconds);
	};

	const describe = (current: Loop | null): string => {
		if (!current)
			return "No loop runs. Start one with /loop <interval> <prompt>, or /loop <prompt> for a self-paced loop.";
		const mode =
			current.intervalSeconds === undefined ? "self-paced" : `every ${formatDelay(current.intervalSeconds)}`;
		const { maxTurns, maxDurationHours, maxCostUsd, maxFailures } = current.limits;
		let next = "not set";
		if (current.paused) next = "paused (/loop resume to go on)";
		else if (current.due || queued(current)) next = "when the agent is idle";
		else if (current.running || current.claimed || current.awaitingStart) {
			next = "after the current loop run settles";
		} else if (current.nextAt !== undefined)
			next = `${clockTime(current.nextAt)} (in ${formatDelay((current.nextAt - Date.now()) / 1000)})`;
		return [
			`Loop (${mode}, started ${clockTime(current.startedAt)}): ${current.prompt}`,
			`Turns: ${sentTurns(current)} of at most ${maxTurns}. Next: ${next}.`,
			`Spend since /loop: ${formatUsd(spent(current, ctxRef))} of ${formatUsd(maxCostUsd)}. Limits: ${maxDurationHours} h, ${maxFailures} failed runs in a row.`,
		].join("\n");
	};

	const start = (ctx: ExtensionContext, prompt: string, intervalSeconds: number | undefined) => {
		const loaded = loadLoopConfig();
		if (loaded.malformed) {
			let version = loaded.malformed;
			try {
				version = `${loaded.malformed}@${statSync(loaded.malformed).mtimeMs}`;
			} catch {
				// unreadable stat: key by path alone
			}
			if (!warned.has(version)) {
				warned.add(version);
				notify(ctx, malformedConfigWarning(loaded.malformed), "warning");
			}
		}
		loopSeq += 1;
		const current: Loop = {
			id: loopSeq,
			prompt,
			limits: loaded.limits,
			startedAt: Date.now(),
			turns: 0,
			failures: 0,
			paused: false,
			due: false,
			awaitingStart: false,
			claimed: false,
			running: false,
			watchdogFailed: false,
			runError: false,
			compactFailed: false,
			reminderDue: false,
			noopStreak: 0,
			missed: false,
		};
		if (intervalSeconds !== undefined) current.intervalSeconds = intervalSeconds;
		loop = current;
		setToolActive(intervalSeconds === undefined);
		if (statusTimer) clearInterval(statusTimer);
		statusTimer = unref(setInterval(showStatus, STATUS_REFRESH_MS));
		const mode = intervalSeconds === undefined ? "self-paced" : `every ${formatDelay(intervalSeconds)}`;
		const { maxTurns, maxDurationHours, maxCostUsd } = current.limits;
		notify(
			ctx,
			`Loop started (${mode}; at most ${maxTurns} turns, ${maxDurationHours} h, ${formatUsd(maxCostUsd)}). /loop off stops it.`,
		);
		fire(current);
	};

	pi.registerTool<typeof LoopNextParams, LoopNextDetails>({
		name: LOOP_NEXT_TOOL,
		label: "Loop next",
		description: `Set the wait before the next turn of a self-paced /loop, or stop the loop. Call it once per loop turn, before you finish. delaySeconds is clamped to ${MIN_NEXT_SECONDS}..${MAX_NEXT_SECONDS}. noop: true says nothing changed. stop: true ends the loop and shows the reason to the user.`,
		annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		defaultActive: false,
		parameters: LoopNextParams,
		outputSchema: LoopNextOutput,
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			remember(ctx);
			const current = loop;
			if (!current || current.intervalSeconds !== undefined || !current.running) {
				const error = "no self-paced loop turn runs now";
				return toolResult(`Error: ${error}.`, { error }, true);
			}
			const delaySeconds = clampNextSeconds(params.delaySeconds);
			const stop = params.stop === true;
			const noop = params.noop === true;
			current.request = { delaySeconds, reason: String(params.reason ?? "").slice(0, 500), stop, noop };
			const text = stop
				? "The loop stops when this run settles."
				: `The next loop turn comes about ${formatDelay(delaySeconds)} after this run settles.`;
			return toolResult(text, { delaySeconds, stop, noop });
		},
	});

	pi.registerCommand(LOOP_COMMAND, {
		description: "Send one prompt again and again: /loop [5m] <prompt>, /loop, /loop off, /loop resume",
		handler: async (args, ctx) => {
			remember(ctx);
			const command = parseLoopCommand(args);
			switch (command.kind) {
				case "status":
					notify(ctx, describe(loop));
					return;
				case "error":
					notify(ctx, command.message, "warning");
					return;
				case "off":
					if (!loop) notify(ctx, "No loop runs.");
					else end("Loop stopped. The current run continues.");
					return;
				case "resume": {
					const current = loop;
					if (!current?.paused) {
						notify(ctx, "No paused loop. Start one with /loop <interval> <prompt>.");
						return;
					}
					current.paused = false;
					notify(ctx, "Loop resumed.");
					fire(current);
					return;
				}
				case "start": {
					if (loop) {
						if (!hasInteractiveUI(ctx)) {
							notify(
								ctx,
								"A loop runs already. Run /loop off first: with no UI, /loop cannot ask to replace it.",
								"warning",
							);
							return;
						}
						const epoch = sessionEpoch;
						const old = loop;
						let replace = false;
						try {
							replace = await ctx.ui.confirm("Replace the loop?", `The current loop sends: ${old.prompt}`);
						} catch {
							replace = false;
						}
						if (!replace) {
							notify(ctx, "The current loop stays.");
							return;
						}
						// The session or the loop changed while the dialog was open.
						if (epoch !== sessionEpoch || loop !== old) return;
						end();
					}
					start(ctx, command.prompt, command.intervalSeconds);
					return;
				}
			}
		},
	});

	/** The loop turn that `current` sent and waits for: not taken yet, not running. */
	const ownTurn = (current: Loop | null, details: unknown): current is Loop => {
		const sent = (details ?? undefined) as { loopId?: unknown; turn?: unknown } | undefined;
		return (
			current !== null &&
			sent !== undefined &&
			sent.loopId === current.id &&
			sent.turn === current.turns &&
			!current.claimed &&
			!current.running
		);
	};

	// The loop section of the state note (@hs1n/mono-turn-kit): once, to the next run
	// after a compaction that is not a loop turn. A loop turn has the prompt, the count
	// and the rule itself. A superseded loop message keeps the section due. Provided
	// before this extension's own before_agent_start handler, so the note reads the run as it came.
	const note = stateNote(pi);
	note.provide("loop", (_ctx, event) => {
		const current = loop;
		if (!current?.reminderDue) return undefined;
		if (event.messageType === "custom" && event.message.customType === LOOP_MESSAGE_TYPE) {
			if (!ownTurn(current, event.message.details)) return KEEP_DUE;
			current.reminderDue = false;
			return undefined;
		}
		current.reminderDue = false;
		return reminderText({
			prompt: current.prompt,
			intervalSeconds: current.intervalSeconds,
			turn: sentTurns(current),
			maxTurns: current.limits.maxTurns,
			paused: current.paused,
		});
	});

	pi.on("before_agent_start", async (event, ctx) => {
		remember(ctx);
		const current = loop;
		// A run that is not a loop turn: the state note gives the loop section.
		if (event.messageType !== "custom" || event.message.customType !== LOOP_MESSAGE_TYPE) return;
		if (ownTurn(current, event.message.details)) {
			if (!current.awaitingStart) {
				// The watchdog gave up on this turn too early: take its failure back.
				clearTimers(current);
				current.due = false;
				if (current.watchdogFailed && current.failures > 0) current.failures -= 1;
			}
			current.awaitingStart = false;
			current.watchdogFailed = false;
			current.claimed = true;
			// The loop turn has the prompt, the count and the rule itself.
			current.reminderDue = false;
			showStatus();
			return;
		}
		return {
			message: {
				customType: LOOP_MESSAGE_TYPE,
				content: SUPERSEDED_TEXT,
				display: true,
				details: { superseded: true },
			},
		};
	});

	pi.on("agent_start", async (_event, ctx) => {
		remember(ctx);
		runOpen = true;
		const current = loop;
		if (!current?.claimed) return;
		current.claimed = false;
		current.running = true;
		current.runError = false;
		current.compactFailed = false;
		current.request = undefined;
		if (current.startTimer) clearTimeout(current.startTimer);
		current.startTimer = undefined;
		showStatus();
	});

	pi.on("agent_end", async (event, ctx) => {
		remember(ctx);
		const current = loop;
		if (!current) return;
		if (current.running) {
			current.runError = endedWithError(event.messages);
			return;
		}
		// Another run ended. Check the limits of a waiting loop turn here too: a slow settle
		// handler of another extension can let the scheduler send it before this loop's own.
		stopWaiting(current);
	});

	pi.on("agent_settled", async (event, ctx) => {
		remember(ctx);
		runOpen = false;
		const current = loop;
		if (!current) return;
		try {
			if (current.running) {
				current.running = false;
				const failed = event.aborted || current.runError || current.compactFailed;
				current.failures = failed ? current.failures + 1 : 0;
				afterRun(current, event.aborted);
				return;
			}
			// Another run settled. The scheduler sends a waiting loop turn; a limit can stop it first.
			stopWaiting(current);
		} catch {
			// best effort: a loop error must never break the session
		}
	});

	// Compaction holds the agent busy. The scheduler sends a waiting loop turn when
	// the agent is idle again: it polls and it watches the compaction events.
	pi.on("session_compact", async (_event, ctx) => {
		remember(ctx);
		if (loop) {
			if (loop.running) loop.compactFailed = false;
			loop.reminderDue = true;
		}
	});
	// A failed compaction inside a loop run makes that run a failed run. A failed
	// compaction dropped no context, so it needs no reminder.
	pi.on("session_compact_failed", async (event, ctx) => {
		remember(ctx);
		if (loop?.running && !event.aborted) loop.compactFailed = true;
	});

	pi.on("session_start", async (_event, ctx) => {
		note.start(ctx);
		sessionEpoch += 1;
		runOpen = false;
		remember(ctx);
		end();
		// A tool left active by an earlier session must not stay declared.
		setToolActive(false);
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		note.end(ctx);
		sessionEpoch += 1;
		runOpen = false;
		end();
	});
}
