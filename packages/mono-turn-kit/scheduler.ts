/**
 * scheduler — one queue of automatic turns for each Pi session.
 *
 * A sibling asks for a turn with `request`. It does not call `sendMessage` with
 * `triggerTurn` itself. The scheduler sends at most one automatic turn for each
 * settled run, in priority order, only when the session is idle and no message
 * is pending, and at most `maxAutoTurns` in a row with no user prompt.
 *
 * Pi 1.8.0 loads each extension through its own jiti instance with
 * `moduleCache: false`, so each extension that imports this library gets its own
 * copy of this module. All state is thus in one `globalThis` slot. Each copy
 * registers its hooks once for each `pi` object, so one session can have many
 * hooks. Pi passes one event object to all of them: the first hook that sees an
 * `agent_settled` event takes it, and the others ignore it.
 *
 * The scheduler never sends from inside `request` or a hook. It arms one timer
 * for the session, and the send happens when the timer fires. Thus all requests
 * of one settled run are in the queue before the choice, whatever the load order.
 * A source that awaits a slow check in its own `agent_settled` handler can still
 * miss that choice; its turn then goes after the next settled run.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { loadTurnKitConfig } from "./config.js";

export type TurnSource = "desk" | "bash-guard" | "goal" | "todo" | "loop";

/**
 * The sources that count toward the session budget. A goal continuation and a loop turn start
 * with no user decision. A desk answer, a todo triage answer and a bash-guard resume follow one,
 * so they do not count, and they still go at the limit.
 */
export const COUNTED_SOURCES: ReadonlySet<TurnSource> = new Set<TurnSource>(["goal", "loop"]);

export interface TurnRequest {
	source: TurnSource;
	/** A second request with the same source and key replaces the first one. */
	key: string;
	message: { customType: string; content: string; display: boolean; details?: unknown };
	/** As the source sends today. */
	deliverAs?: "followUp";
	/** Ms epoch. A request past this time is dropped, not sent. */
	expiresAt?: number;
}

export interface TurnScheduler {
	request(req: TurnRequest): void;
	cancel(source: TurnSource, key?: string): void;
	pending(): readonly TurnRequest[];
}

/** Lower is sent first. A user prompt goes before all of them. */
export const PRIORITY: Readonly<Record<TurnSource, number>> = {
	desk: 0,
	"bash-guard": 1,
	goal: 2,
	todo: 3,
	loop: 4,
};

/** The wait after a request or a settled run before the choice, so that one run's requests are all in. */
export const SETTLE_DELAY_MS = 100;
/** The poll while the session is busy, compacting or has a pending message. */
export const BUSY_POLL_MS = 1_000;
/** The wait after an `input` event, so the user prompt starts its run before any automatic send. */
export const INPUT_HOLD_MS = 1_000;
/** A send that started no run in this time, while the session stays idle, frees the slot. */
export const SEND_GRACE_MS = 5_000;

const STATE_KEY = Symbol.for("mono-turn-kit.v1");
const STATE_VERSION = 1;

interface Entry {
	req: TurnRequest;
	pi: ExtensionAPI;
	seq: number;
}

interface InFlight {
	sentAt: number;
	/** An `agent_start` came after the send. */
	started: boolean;
	/** The session was busy after the send: Pi began to start the run. */
	seenBusy: boolean;
}

interface SessionSlot {
	id: string;
	queue: Entry[];
	ctx: ExtensionContext;
	inFlight?: InFlight;
	/** Counted automatic sends since the last user prompt. */
	count: number;
	/** The budget notice was shown since the last user prompt. */
	noticed: boolean;
	timer?: ReturnType<typeof setTimeout>;
	timerAt?: number;
	holdUntil: number;
	/** The last `agent_settled` event object that this slot took. */
	lastSettled?: object;
}

interface TurnKitState {
	version: number;
	sessions: Map<string, SessionSlot>;
	hooked: WeakSet<object>;
	warned: Set<string>;
	seq: number;
}

function state(): TurnKitState {
	const g = globalThis as Record<symbol, unknown>;
	const existing = g[STATE_KEY] as TurnKitState | undefined;
	if (existing && existing.version === STATE_VERSION) return existing;
	const fresh: TurnKitState = {
		version: STATE_VERSION,
		sessions: new Map(),
		hooked: new WeakSet(),
		warned: new Set(),
		seq: 0,
	};
	g[STATE_KEY] = fresh;
	return fresh;
}

function sessionId(ctx: ExtensionContext): string | undefined {
	try {
		return ctx.sessionManager.getSessionId();
	} catch {
		return undefined;
	}
}

function slotFor(ctx: ExtensionContext): SessionSlot | undefined {
	const id = sessionId(ctx);
	return id === undefined ? undefined : state().sessions.get(id);
}

function isLive(slot: SessionSlot): boolean {
	return state().sessions.get(slot.id) === slot;
}

function clearTimer(slot: SessionSlot): void {
	if (slot.timer !== undefined) clearTimeout(slot.timer);
	slot.timer = undefined;
	slot.timerAt = undefined;
}

/** Arm the session timer. An earlier armed time wins; a later one waits for it. */
function arm(slot: SessionSlot, delayMs: number): void {
	if (!isLive(slot) || slot.queue.length === 0) return;
	const at = Date.now() + delayMs;
	if (slot.timer !== undefined && slot.timerAt !== undefined && slot.timerAt <= at) return;
	clearTimer(slot);
	const timer = setTimeout(() => drain(slot), delayMs);
	(timer as { unref?: () => void }).unref?.();
	slot.timer = timer;
	slot.timerAt = at;
}

function dropExpired(slot: SessionSlot, now: number): void {
	slot.queue = slot.queue.filter((e) => e.req.expiresAt === undefined || e.req.expiresAt > now);
}

function ordered(queue: readonly Entry[]): Entry[] {
	return [...queue].sort((a, b) => PRIORITY[a.req.source] - PRIORITY[b.req.source] || a.seq - b.seq);
}

function sessionIsOpen(ctx: ExtensionContext): boolean {
	try {
		return ctx.isIdle() && !ctx.hasPendingMessages();
	} catch {
		return false;
	}
}

function isBusy(ctx: ExtensionContext): boolean {
	try {
		return !ctx.isIdle();
	} catch {
		return false;
	}
}

function notify(ctx: ExtensionContext, text: string): void {
	try {
		ctx.ui.notify(text, "warning");
	} catch {
		// a stale ctx: the notice is best effort
	}
}

function release(slot: SessionSlot, sent: InFlight): void {
	if (slot.inFlight !== sent) return;
	slot.inFlight = undefined;
	arm(slot, SETTLE_DELAY_MS);
}

function drain(slot: SessionSlot): void {
	slot.timer = undefined;
	slot.timerAt = undefined;
	if (!isLive(slot)) return;
	const now = Date.now();
	dropExpired(slot, now);
	if (slot.queue.length === 0) return;

	if (slot.inFlight) {
		if (isBusy(slot.ctx)) slot.inFlight.seenBusy = true;
		const open = sessionIsOpen(slot.ctx);
		// Only a run that began to start and then went idle with no `agent_start` is stuck: a
		// failed start. A send that Pi deferred to the end of an `agent_settled` emission is
		// idle but not stuck; it stays in flight until its run settles.
		const stuck =
			slot.inFlight.seenBusy && !slot.inFlight.started && open && now - slot.inFlight.sentAt >= SEND_GRACE_MS;
		if (!stuck) {
			arm(slot, BUSY_POLL_MS);
			return;
		}
		slot.inFlight = undefined;
	}
	if (slot.holdUntil > now) {
		arm(slot, slot.holdUntil - now);
		return;
	}
	if (!sessionIsOpen(slot.ctx)) {
		arm(slot, BUSY_POLL_MS);
		return;
	}

	const queue = ordered(slot.queue);
	let limit: number | undefined;
	const paused = (): boolean => {
		limit ??= loadTurnKitConfig(state().warned).maxAutoTurns;
		return slot.count >= limit;
	};
	const next = queue.find((e) => !COUNTED_SOURCES.has(e.req.source) || !paused());
	if (!next) {
		if (!slot.noticed) {
			slot.noticed = true;
			notify(slot.ctx, `Automatic turns paused after ${limit} in a row. Type a prompt to go on.`);
		}
		return;
	}

	slot.queue = slot.queue.filter((e) => e !== next);
	if (COUNTED_SOURCES.has(next.req.source)) slot.count++;
	const sent: InFlight = { sentAt: now, started: false, seenBusy: false };
	slot.inFlight = sent;
	const options: { triggerTurn: true; deliverAs?: "followUp" } = { triggerTurn: true };
	if (next.req.deliverAs) options.deliverAs = next.req.deliverAs;
	try {
		const result = next.pi.sendMessage(next.req.message, options) as unknown;
		if (result instanceof Promise) result.catch(() => release(slot, sent));
	} catch {
		release(slot, sent);
		return;
	}
	// Pi 1.8.0 marks the run active in the same tick as the send. An idle session here means
	// Pi deferred the send to the end of an `agent_settled` emission.
	if (isBusy(slot.ctx)) sent.seenBusy = true;
	arm(slot, SEND_GRACE_MS);
}

function registerHooks(pi: ExtensionAPI): void {
	const s = state();
	if (s.hooked.has(pi)) return;
	s.hooked.add(pi);

	pi.on("agent_start", (_event, ctx) => {
		const slot = slotFor(ctx);
		if (slot?.inFlight) slot.inFlight.started = true;
	});

	pi.on("agent_settled", (event, ctx) => {
		const slot = slotFor(ctx);
		if (!slot || slot.lastSettled === event) return;
		slot.lastSettled = event;
		slot.ctx = ctx;
		slot.inFlight = undefined;
		arm(slot, SETTLE_DELAY_MS);
	});

	pi.on("input", (event, ctx) => {
		const slot = slotFor(ctx);
		if (!slot) return;
		if (event.source === "interactive" || event.source === "rpc") {
			slot.count = 0;
			slot.noticed = false;
		}
		// An input that starts no run (a command, or one that an extension handled) leaves the
		// session idle; the timer then sends after the hold. A run that starts makes it wait.
		slot.holdUntil = Date.now() + INPUT_HOLD_MS;
		clearTimer(slot);
		arm(slot, INPUT_HOLD_MS);
	});

	const afterCompaction = (_event: unknown, ctx: ExtensionContext): void => {
		const slot = slotFor(ctx);
		if (slot) arm(slot, SETTLE_DELAY_MS);
	};
	pi.on("session_compact", afterCompaction);
	pi.on("session_compact_failed", afterCompaction);

	pi.on("session_shutdown", (_event, ctx) => {
		const id = sessionId(ctx);
		if (id === undefined) return;
		const slot = state().sessions.get(id);
		if (!slot) return;
		clearTimer(slot);
		slot.queue = [];
		state().sessions.delete(id);
	});
}

/** One scheduler for each session id; it subscribes to the hooks it needs once for each `pi` object. */
export function turnScheduler(pi: ExtensionAPI, ctx: ExtensionContext): TurnScheduler {
	registerHooks(pi);
	const s = state();
	const id = sessionId(ctx) ?? "";
	let slot = s.sessions.get(id);
	if (slot) {
		slot.ctx = ctx;
	} else {
		slot = { id, queue: [], ctx, count: 0, noticed: false, holdUntil: 0 };
		s.sessions.set(id, slot);
	}
	const own = slot;

	return {
		request(req: TurnRequest): void {
			if (!isLive(own)) return;
			if (req.expiresAt !== undefined && req.expiresAt <= Date.now()) return;
			const same = own.queue.find((e) => e.req.source === req.source && e.req.key === req.key);
			if (same) {
				same.req = req;
				same.pi = pi;
			} else {
				own.queue.push({ req, pi, seq: ++state().seq });
			}
			arm(own, SETTLE_DELAY_MS);
		},
		cancel(source: TurnSource, key?: string): void {
			if (!isLive(own)) return;
			own.queue = own.queue.filter((e) => e.req.source !== source || (key !== undefined && e.req.key !== key));
			if (own.queue.length === 0) clearTimer(own);
		},
		pending(): readonly TurnRequest[] {
			if (!isLive(own)) return [];
			return ordered(own.queue).map((e) => e.req);
		},
	};
}

/** Test reset: stop each session timer and drop the shared slot. */
export function __resetTurnKit(): void {
	const g = globalThis as Record<symbol, unknown>;
	const existing = g[STATE_KEY] as TurnKitState | undefined;
	if (existing?.sessions) {
		for (const slot of existing.sessions.values()) clearTimer(slot);
	}
	delete g[STATE_KEY];
}
