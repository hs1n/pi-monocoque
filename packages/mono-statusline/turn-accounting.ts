export type TurnPhase = "idle" | "processing" | "tool" | "done" | "error";

export interface TurnSnapshot {
	phase: TurnPhase;
	toolCount: number;
	activeToolCount: number;
	/** The most recently started tool still active, if any. */
	activeToolName?: string;
	errorCount: number;
	toolElapsedMs: number;
	turnElapsedMs: number;
}

export interface SessionTotals {
	turns: number;
	tools: number;
	errors: number;
	turnElapsedMs: number;
}

export interface TurnAccounting {
	reset(): TurnSnapshot;
	resetSession(): TurnSnapshot;
	/** `agent_start`: counts now cover the whole run, across its model turns. */
	startRun(): TurnSnapshot;
	/** `agent_end`: settle the run's summary and add it to the session totals. */
	endRun(): TurnSnapshot;
	inRun(): boolean;
	startTurn(): TurnSnapshot;
	startTool(toolCallId: string, toolName?: string): TurnSnapshot;
	endTool(toolCallId: string, isError: boolean): TurnSnapshot;
	endTurn(): TurnSnapshot;
	snapshot(): TurnSnapshot;
	sessionTotals(): SessionTotals;
}

interface ActiveTool {
	name: string;
	startedAt: number;
}

export interface TurnAccountingOptions {
	now?: () => number;
}

const INITIAL_SNAPSHOT: TurnSnapshot = {
	phase: "idle",
	toolCount: 0,
	activeToolCount: 0,
	errorCount: 0,
	toolElapsedMs: 0,
	turnElapsedMs: 0,
};

const elapsedSince = (startedAt: number | null, now: number): number =>
	startedAt === null ? 0 : Math.max(0, now - startedAt);

export function createTurnAccounting(options: TurnAccountingOptions = {}): TurnAccounting {
	const now = options.now ?? (() => Date.now());
	let phase: TurnPhase = INITIAL_SNAPSHOT.phase;
	let turnStartedAt: number | null = null;
	let turnElapsedMs = INITIAL_SNAPSHOT.turnElapsedMs;
	let toolCount = INITIAL_SNAPSHOT.toolCount;
	let errorCount = INITIAL_SNAPSHOT.errorCount;
	let toolElapsedMs = INITIAL_SNAPSHOT.toolElapsedMs;
	let activeTools = new Map<string, ActiveTool>();
	let session: SessionTotals = { turns: 0, tools: 0, errors: 0, turnElapsedMs: 0 };
	// Inside a run, Pi's turn_start / turn_end mark one model response and its
	// tools: the summary must add them up, not restart at each one.
	let runActive = false;

	const snapshot = (): TurnSnapshot => {
		const activeToolName = [...activeTools.values()].at(-1)?.name;
		return {
			phase,
			toolCount,
			activeToolCount: activeTools.size,
			...(activeToolName ? { activeToolName } : {}),
			errorCount,
			toolElapsedMs,
			turnElapsedMs: turnStartedAt === null ? turnElapsedMs : elapsedSince(turnStartedAt, now()),
		};
	};

	const reset = (): TurnSnapshot => {
		phase = INITIAL_SNAPSHOT.phase;
		turnStartedAt = null;
		turnElapsedMs = INITIAL_SNAPSHOT.turnElapsedMs;
		toolCount = INITIAL_SNAPSHOT.toolCount;
		errorCount = INITIAL_SNAPSHOT.errorCount;
		toolElapsedMs = INITIAL_SNAPSHOT.toolElapsedMs;
		activeTools = new Map();
		return snapshot();
	};

	const resetSession = (): TurnSnapshot => {
		session = { turns: 0, tools: 0, errors: 0, turnElapsedMs: 0 };
		runActive = false;
		return reset();
	};

	const begin = (): TurnSnapshot => {
		reset();
		phase = "processing";
		turnStartedAt = now();
		return snapshot();
	};

	const startRun = (): TurnSnapshot => {
		runActive = true;
		return begin();
	};

	const startTurn = (): TurnSnapshot => {
		if (!runActive) return begin();
		if (activeTools.size === 0) phase = "processing";
		return snapshot();
	};

	const startTool = (toolCallId: string, toolName = ""): TurnSnapshot => {
		if (turnStartedAt === null) {
			return snapshot();
		}

		toolCount += 1;
		phase = "tool";
		activeTools.set(toolCallId, { name: toolName, startedAt: now() });
		return snapshot();
	};

	const endTool = (toolCallId: string, isError: boolean): TurnSnapshot => {
		const active = activeTools.get(toolCallId);
		if (active === undefined) return snapshot();
		activeTools.delete(toolCallId);

		toolElapsedMs += Math.max(0, now() - active.startedAt);
		if (isError) errorCount += 1;

		if (activeTools.size > 0) phase = "tool";
		else phase = errorCount > 0 ? "error" : "processing";
		return snapshot();
	};

	const settle = (): TurnSnapshot => {
		turnElapsedMs = elapsedSince(turnStartedAt, now());
		phase = errorCount > 0 ? "error" : "done";
		turnStartedAt = null;
		activeTools = new Map();
		session = {
			turns: session.turns + 1,
			tools: session.tools + toolCount,
			errors: session.errors + errorCount,
			turnElapsedMs: session.turnElapsedMs + turnElapsedMs,
		};
		return snapshot();
	};

	const endTurn = (): TurnSnapshot => {
		// A turn_end with no turn_start (Pi emits one when a run fails between
		// turns) must not add the previous turn's counts to the session again.
		if (turnStartedAt === null) return snapshot();
		// Inside a run the run goes on: agent_end settles it.
		if (runActive) return snapshot();
		return settle();
	};

	const endRun = (): TurnSnapshot => {
		if (!runActive) return snapshot();
		runActive = false;
		if (turnStartedAt === null) return snapshot();
		return settle();
	};

	const sessionTotals = (): SessionTotals => ({ ...session });

	return {
		reset,
		resetSession,
		startRun,
		endRun,
		inRun: () => runActive,
		startTurn,
		startTool,
		endTool,
		endTurn,
		snapshot,
		sessionTotals,
	};
}
