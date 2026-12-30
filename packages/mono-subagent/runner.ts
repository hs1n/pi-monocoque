/**
 * runner — run one profile as a child `AgentSession` and return its final text.
 *
 * The child keeps its session in memory. With `transcriptDir`, it also writes a
 * normal Pi session file there (see transcripts.ts). It shares the launcher's model services
 * (`childModelServices`), and loads only the extensions its profile names, so it
 * never carries this package's `Agent` tool: one level of dispatch, no recursion.
 * Skills, prompt templates and themes are not loaded; project context files
 * (AGENTS.md and friends) are, because a child needs the project's rules.
 *
 * Teardown emits `session_shutdown` before `dispose()`, so a loaded extension
 * runs its cleanup; `dispose()` alone never fires it.
 *
 * Live progress: `onToolStart` gets each tool call with a one-line summary
 * (tool-summary.ts), `onUsage` the running tokens and cost after each assistant
 * message, and `onSession` the transcript path as soon as the child exists.
 * The usage is summed from each `message_end`, because `getSessionStats()`
 * lags one message behind during the run.
 */

import { accessSync, chmodSync, constants, existsSync, lstatSync, mkdirSync, readdirSync } from "node:fs";
import type { Model, Usage } from "@earendil-works/pi-ai";
import {
	type AgentSession,
	createAgentSession,
	DefaultResourceLoader,
	getAgentDir,
	type LoadExtensionsResult,
	type ModelRegistry,
	SessionManager,
	type SessionShutdownEvent,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { configPath, parseModelKey } from "@hs1n/rpiv-config";
import { CONFIG_FILE, CONFIG_NAME, type ThinkingLevel } from "./config.js";
import { childModelServices } from "./pi-compat.js";
import type { ProfileSpec } from "./profiles.js";
import { summarizeToolCall } from "./tool-summary.js";

/** Tokens and cost of a child, so far or in total. */
export interface ChildUsage {
	tokens: { input: number; output: number; total: number };
	cost: number;
}

/** The most a child may use before the runner stops it. */
export interface ChildLimits {
	/** Model turns (assistant messages). The child stops when turn N asks for one more. */
	maxTurns: number;
	/** Wall time from the start of the run, after the concurrency slot is granted. */
	wallTimeMs: number;
}

export interface RunProfileOptions {
	profile: ProfileSpec;
	prompt: string;
	cwd: string;
	modelRegistry: ModelRegistry;
	/** Already resolved; undefined ⇒ the host default. */
	model: Model<any> | undefined;
	thinking: ThinkingLevel | undefined;
	signal?: AbortSignal;
	/** Called for each tool the child starts, with its name and a one-line summary of its arguments. */
	onToolStart?: (toolName: string, summary: string) => void;
	/** Called after each assistant message with the child's running tokens and cost. */
	onUsage?: (usage: ChildUsage) => void;
	/** Called once the child session exists, with its transcript path (absent without a transcript). */
	onSession?: (info: { transcriptPath?: string }) => void;
	/** False ⇒ a profile whose guard allows turning it off runs without its guard. Default true. */
	workerGuard?: boolean;
	/** Write the child's session file into this folder. Absent ⇒ no file. */
	transcriptDir?: string;
	/** The parent's session file, for the `parentSession` field of the child's header. */
	parentSessionFile?: string;
	/** Test seam: the agent dir the child's resource loader reads. */
	agentDir?: string;
	/** Stop the child at this turn count or wall time. Absent ⇒ no limit. */
	limits?: ChildLimits;
}

export interface RunProfileResult {
	text: string;
	/** `stop` on a clean finish; `aborted`, `error`, `length` or `limit` (a turn or wall-time limit) otherwise. */
	stopReason: string;
	errorMessage?: string;
	toolCalls: number;
	tokens: { input: number; output: number; total: number };
	cost: number;
	/** The full usage summed from the child's messages; absent when no message carried usage. */
	usage?: Usage;
	/** The provider and model of the first message that carried usage. */
	usageProvider?: string;
	usageModel?: string;
	/** The child's session file, when it exists on disk. */
	transcriptPath?: string;
}

/** A model key in `models.json` that the launcher's registry does not know. */
export class UnresolvedModelError extends Error {
	constructor(readonly key: string) {
		super(
			`model "${key}" is not available on this Pi host — expected "provider/model-id" for a known model; check ${configPath(CONFIG_NAME, CONFIG_FILE)}`,
		);
		this.name = "UnresolvedModelError";
	}
}

/** Model key → registry model. No key ⇒ undefined; an unknown key throws, never a silent fallback. */
export function resolveModelKey(modelRegistry: ModelRegistry, key: string | undefined): Model<any> | undefined {
	if (!key) return undefined;
	const parsed = parseModelKey(key);
	const model = parsed ? (modelRegistry.find(parsed.provider, parsed.modelId) as Model<any> | undefined) : undefined;
	if (!model) throw new UnresolvedModelError(key);
	return model;
}

/**
 * Keep only the extensions the profile names, matched on the resolved path,
 * plus the profile's declared guard. A guard is an inline extension, so no
 * profile pattern matches its path; without this exception it would be dropped.
 * The runner adds the guard only when its declaration is enabled, so keeping
 * its path is safe.
 */
export function filterExtensions(profile: ProfileSpec, base: LoadExtensionsResult): LoadExtensionsResult {
	const keep = (path: string) => path === profile.guard.path || profile.extensions.some((re) => re.test(path));
	return {
		...base,
		extensions: base.extensions.filter((ext) => keep(ext.resolvedPath ?? "")),
	};
}

interface AssistantLike {
	role: "assistant";
	stopReason?: string;
	errorMessage?: string;
	content?: unknown;
}

function hasToolCall(message: AssistantLike): boolean {
	return Array.isArray(message.content) && message.content.some((c) => (c as { type?: unknown })?.type === "toolCall");
}

/**
 * The agent loop calls the model again after a message with a tool call, for
 * each stop reason except `error` and `aborted`: also after `stop`, and after
 * `length`, where it fails the cut-off calls and then continues.
 */
function callsModelAgain(message: AssistantLike): boolean {
	return message.stopReason !== "error" && message.stopReason !== "aborted" && hasToolCall(message);
}

interface UsageLike {
	input?: unknown;
	output?: unknown;
	cacheRead?: unknown;
	cacheWrite?: unknown;
	cacheWrite1h?: unknown;
	reasoning?: unknown;
	imageOutput?: unknown;
	cost?: { input?: unknown; output?: unknown; cacheRead?: unknown; cacheWrite?: unknown; total?: unknown };
}

/** A zeroed `Usage` aggregate for the messages of one child. */
export function emptyUsage(): Usage {
	return {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
}

/** The running progress shape of `usage`: tokens and cost, as details and the widget show them. */
export function progressUsage(usage: Usage): ChildUsage {
	return {
		tokens: { input: usage.input, output: usage.output, total: usage.totalTokens },
		cost: usage.cost.total,
	};
}

function count(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/**
 * Add the usage of one assistant message to `total`, field by field, so the sum
 * keeps the `Usage` shape a usage record needs. The total counts cache reads
 * and writes, the same way as `getSessionStats()`. Returns false when the
 * message has no usage.
 */
/**
 * Add the usage a child spent outside its messages: `usage` entries an
 * extension appended, and the side calls behind `compaction` and
 * `branch_summary` entries. Pi's `getSessionStats` counts these too, so without
 * them the parent's record would be lower than the child's own cost.
 */
export function addEntryUsage(total: Usage, entries: readonly unknown[]): boolean {
	let added = false;
	for (const entry of entries) {
		if (typeof entry !== "object" || entry === null) continue;
		const e = entry as { type?: unknown; usage?: unknown };
		if (e.type !== "usage" && e.type !== "compaction" && e.type !== "branch_summary") continue;
		if (addMessageUsage(total, { role: "assistant", usage: e.usage })) added = true;
	}
	return added;
}

export function addMessageUsage(total: Usage, message: unknown): boolean {
	if (typeof message !== "object" || message === null) return false;
	const m = message as { role?: unknown; usage?: UsageLike };
	if ((m.role !== "assistant" && m.role !== "toolResult") || typeof m.usage !== "object" || m.usage === null)
		return false;
	const u = m.usage;
	const input = count(u.input);
	const output = count(u.output);
	const cacheRead = count(u.cacheRead);
	const cacheWrite = count(u.cacheWrite);
	total.input += input;
	total.output += output;
	total.cacheRead += cacheRead;
	total.cacheWrite += cacheWrite;
	total.totalTokens += input + output + cacheRead + cacheWrite;
	for (const key of ["cacheWrite1h", "reasoning", "imageOutput"] as const) {
		const value = count(u[key]);
		if (value) total[key] = count(total[key]) + value;
	}
	total.cost.input += count(u.cost?.input);
	total.cost.output += count(u.cost?.output);
	total.cost.cacheRead += count(u.cost?.cacheRead);
	total.cost.cacheWrite += count(u.cost?.cacheWrite);
	total.cost.total += count(u.cost?.total);
	return true;
}

/** The provider and model of a message that carried usage, when it names them. */
export function messageUsageSource(message: unknown): { provider?: string; model?: string } {
	if (typeof message !== "object" || message === null) return {};
	const m = message as { provider?: unknown; model?: unknown; responseModel?: unknown };
	const provider = typeof m.provider === "string" && m.provider ? m.provider : undefined;
	const model =
		typeof m.responseModel === "string" && m.responseModel
			? m.responseModel
			: typeof m.model === "string" && m.model
				? m.model
				: undefined;
	return { provider, model };
}

/** The text of the last assistant message that has text: a stopped child often ends on a tool call. */
function lastAssistantText(session: AgentSession): string {
	const messages = session.messages as readonly { role?: string; content?: unknown }[];
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i];
		if (m?.role !== "assistant" || !Array.isArray(m.content)) continue;
		const text = m.content
			.filter((c): c is { type: "text"; text: string } => c?.type === "text" && typeof c.text === "string")
			.map((c) => c.text)
			.join("")
			.trim();
		if (text) return text;
	}
	return "";
}

function lastAssistant(session: AgentSession): AssistantLike | undefined {
	const messages = session.messages as readonly { role?: string }[];
	for (let i = messages.length - 1; i >= 0; i--) {
		if (messages[i]?.role === "assistant") return messages[i] as AssistantLike;
	}
	return undefined;
}

async function teardown(session: AgentSession): Promise<void> {
	try {
		if (session.hasExtensionHandlers("session_shutdown")) {
			const shutdown: SessionShutdownEvent = { type: "session_shutdown", reason: "quit" };
			await session.extensionRunner.emit(shutdown);
		}
	} catch {
		// best effort: never block dispose
	} finally {
		session.dispose();
	}
}

/** The result of a call that stops on its abort signal before a model call. */
function abortedResult(): RunProfileResult {
	return { text: "", stopReason: "aborted", toolCalls: 0, tokens: { input: 0, output: 0, total: 0 }, cost: 0 };
}

/** Only the owner may list or read a transcript folder: the transcripts hold the child's prompts and file text. */
const TRANSCRIPT_DIR_MODE = 0o700;

/**
 * Set an existing transcript folder to 0700 when it holds nothing but session
 * files (`*.jsonl`). A folder that also holds other files, or a symlink, may be
 * shared, so its mode stays. Best effort: a chmod that fails does not stop the run.
 */
function restrictTranscriptDir(dir: string): void {
	try {
		if (!lstatSync(dir).isDirectory()) return;
		const onlyTranscripts = readdirSync(dir, { withFileTypes: true }).every(
			(entry) => entry.isFile() && entry.name.endsWith(".jsonl"),
		);
		if (onlyTranscripts) chmodSync(dir, TRANSCRIPT_DIR_MODE);
	} catch {
		// Not ours to change.
	}
}

/**
 * True when `dir` exists (or can be made) and the process can write to it. A
 * folder that this call makes gets mode 0700, and so does each missing parent.
 */
function writableDir(dir: string): boolean {
	try {
		const existed = existsSync(dir);
		mkdirSync(dir, { recursive: true, mode: TRANSCRIPT_DIR_MODE });
		if (existed) restrictTranscriptDir(dir);
		accessSync(dir, constants.W_OK);
		return true;
	} catch {
		return false;
	}
}

/**
 * A file-backed session manager when `transcriptDir` is set and writable,
 * else an in-memory one. Transcripts are best effort: a folder that cannot be
 * written must not fail the dispatch.
 */
function childSessionManager(options: RunProfileOptions): SessionManager {
	if (!options.transcriptDir || !writableDir(options.transcriptDir)) return SessionManager.inMemory(options.cwd);
	const parentSession = options.parentSessionFile;
	return SessionManager.create(options.cwd, options.transcriptDir, parentSession ? { parentSession } : undefined);
}

/**
 * The child's session file, if Pi wrote it. Pi writes the file only after the
 * first message, so a child that stops before its prompt has no file.
 */
function transcriptPath(session: AgentSession): { transcriptPath?: string } {
	try {
		const file = session.sessionManager.getSessionFile();
		return file && existsSync(file) ? { transcriptPath: file } : {};
	} catch {
		return {};
	}
}

export async function runProfile(options: RunProfileOptions): Promise<RunProfileResult> {
	const { profile, cwd, signal } = options;
	// Check the signal before each costly step. `session.abort()` before
	// `prompt()` does not stop the prompt, so an aborted call must not get there.
	if (signal?.aborted) return abortedResult();
	const agentDir = options.agentDir ?? getAgentDir();
	const settingsManager = SettingsManager.create(cwd, agentDir);
	const guard = profile.guard.enabled({ workerGuard: options.workerGuard }) ? profile.guard : undefined;
	// A fresh loader per child: a loader's extension runtime must not be shared
	// between concurrent children.
	const resourceLoader = new DefaultResourceLoader({
		cwd,
		agentDir,
		settingsManager,
		noSkills: true,
		noPromptTemplates: true,
		noThemes: true,
		extensionFactories: guard ? [guard.create(cwd, profile.name)] : [],
		extensionsOverride: (base) => filterExtensions(profile, base),
		appendSystemPromptOverride: (base) => [...base, profile.prompt],
	});
	await resourceLoader.reload();
	// A guard that failed to load must fail closed: the child runs with no guard otherwise.
	const loaded = resourceLoader.getExtensions();
	const loadedPaths = new Set(loaded.extensions.map((ext) => ext.resolvedPath ?? ""));
	const guardError = (path: string) =>
		loaded.errors.find((e) => e.path === path)?.error ?? "the extension is missing from the loaded set";
	if (guard && !loadedPaths.has(guard.path)) {
		throw new Error(`the ${profile.name} ${guard.label} did not load (${guardError(guard.path)})`);
	}
	if (signal?.aborted) return abortedResult();

	const { session } = await createAgentSession({
		cwd,
		agentDir,
		...childModelServices(options.modelRegistry),
		resourceLoader,
		settingsManager,
		sessionManager: childSessionManager(options),
		model: options.model,
		thinkingLevel: options.thinking,
		tools: [...profile.tools],
	});

	const onAbort = () => {
		void session.abort().catch(() => {});
	};
	signal?.addEventListener("abort", onAbort, { once: true });
	// A limit stops the child the same way as the caller's abort. The runner
	// still awaits the prompt, so the caller's concurrency slot stays taken
	// until the child settles.
	let limitHit: string | undefined;
	const stopAtLimit = (reason: string) => {
		if (limitHit || signal?.aborted) return;
		limitHit = reason;
		onAbort();
	};
	const limits = options.limits;
	const timer = limits
		? setTimeout(
				() => stopAtLimit(`the child reached its wall-time limit of ${formatDuration(limits.wallTimeMs)}`),
				limits.wallTimeMs,
			)
		: undefined;
	timer?.unref?.();
	let turns = 0;
	const usage = emptyUsage();
	let hasUsage = false;
	let source: { provider?: string; model?: string } = {};
	const turnLimit = limits ? `the child reached its limit of ${limits.maxTurns} turns` : "";
	const unsubscribe = session.subscribe((event) => {
		const type = event.type as string;
		// Pi calls the model again after a retry wait or at a new turn (for example
		// after an overflow compaction). At the turn limit, that call must not start.
		if (limits && turns >= limits.maxTurns && (type === "turn_start" || type === "auto_retry_start")) {
			stopAtLimit(turnLimit);
		}
		// A retry, a compaction or a new turn after a limit: abort again, because
		// an abort that lands between runs does not stop the next one. Pi makes the
		// abort handle of a retry wait just after `auto_retry_start`, so abort once
		// more after the event.
		if (limitHit && (type === "turn_start" || type === "auto_retry_start" || type === "compaction_start")) {
			onAbort();
			queueMicrotask(onAbort);
		}
		if (event.type === "message_end" && (event.message as { role?: unknown }).role === "assistant") {
			turns++;
			if (limits && turns >= limits.maxTurns && callsModelAgain(event.message as AssistantLike)) {
				stopAtLimit(turnLimit);
			}
		}
		if (event.type === "tool_execution_start") {
			options.onToolStart?.(event.toolName, summarizeToolCall(event.toolName, event.args));
		} else if (event.type === "message_end" && addMessageUsage(usage, event.message)) {
			if (!hasUsage) source = messageUsageSource(event.message);
			hasUsage = true;
			options.onUsage?.(progressUsage(usage));
		}
	});
	try {
		const file = options.transcriptDir ? session.sessionManager.getSessionFile() : undefined;
		options.onSession?.(file ? { transcriptPath: file } : {});
	} catch {
		// best effort: a missing path must never fail the dispatch
	}
	try {
		// The result of the child as it stands: its usage, text and transcript
		// path, also after an abort, a limit or a throw.
		const settle = (stopReason: string, errorMessage: string | undefined): RunProfileResult => {
			const stats = session.getSessionStats();
			try {
				if (addEntryUsage(usage, session.sessionManager.getEntries())) {
					if (!hasUsage) source = {};
					hasUsage = true;
				}
			} catch {
				// best effort: a session manager without entries leaves the message usage as it is
			}
			return {
				// A child that did not finish often ends on a tool call: take the last text it wrote.
				text: stopReason === "stop" ? (session.getLastAssistantText() ?? "") : lastAssistantText(session),
				stopReason,
				errorMessage,
				toolCalls: stats.toolCalls,
				tokens: { input: stats.tokens.input, output: stats.tokens.output, total: stats.tokens.total },
				cost: stats.cost,
				...(hasUsage
					? {
							usage: { ...usage, cost: { ...usage.cost } },
							usageProvider: source.provider,
							usageModel: source.model,
						}
					: {}),
				...transcriptPath(session),
			};
		};
		try {
			await session.bindExtensions({});
			if (signal?.aborted) return settle("aborted", undefined);
			if (limitHit) return settle("limit", limitHit);
			// prompt() resolves on abort too: the SDK records stopReason "aborted".
			// Its preflight (input hooks, auth checks) runs before the run is active,
			// when abort() does nothing and the run start clears a request: abort
			// again once the run has started, or the child runs its whole turn.
			await session.prompt(options.prompt, {
				expandPromptTemplates: false,
				preflightResult: (disposition) => {
					if (disposition === "started" && (signal?.aborted || limitHit)) void session.abort().catch(() => {});
				},
			});
		} catch (e) {
			// A throw after the child exists still returns what the child spent and wrote.
			if (signal?.aborted) return settle("aborted", undefined);
			if (limitHit !== undefined) return settle("limit", limitHit);
			return settle("error", e instanceof Error ? e.message : String(e));
		}
		const last = lastAssistant(session);
		if (signal?.aborted) return settle("aborted", undefined);
		// Only a final answer (a `stop` with no tool call) wins over a limit.
		if (limitHit !== undefined && !(last?.stopReason === "stop" && !hasToolCall(last))) {
			return settle("limit", limitHit);
		}
		return settle(last?.stopReason ?? "error", last?.errorMessage);
	} finally {
		if (timer) clearTimeout(timer);
		unsubscribe();
		signal?.removeEventListener("abort", onAbort);
		await teardown(session);
	}
}

/** A wall time as minutes and seconds, for the stop message. */
function formatDuration(ms: number): string {
	const seconds = Math.round(ms / 1000);
	if (seconds < 60) return `${seconds} s`;
	const minutes = Math.floor(seconds / 60);
	const rest = seconds % 60;
	return rest ? `${minutes} min ${rest} s` : `${minutes} min`;
}

/** The limiter rejects with this when the caller's signal aborts before the task starts. */
export class LimiterAbortError extends Error {
	constructor() {
		super("aborted while waiting for a free subagent slot");
		this.name = "LimiterAbortError";
	}
}

/**
 * Called while a task waits for a slot, with the number of tasks ahead of it in
 * the queue: once when it joins the queue, then each time that number changes.
 * Never called for a task that gets a slot at once.
 */
export type QueuePositionListener = (ahead: number) => void;

export type Limiter = <T>(task: () => Promise<T>, signal?: AbortSignal, onQueued?: QueuePositionListener) => Promise<T>;

interface Waiter {
	grant: () => void;
	onQueued?: QueuePositionListener;
	/** The position last sent to `onQueued`. */
	position: number;
}

/**
 * A FIFO counting semaphore: at most `limit()` tasks at once, and waiters start
 * in arrival order. `limit` is read on each acquire and release, so a raised
 * `maxConcurrency` starts more waiters at once.
 *
 * A release with a waiter in the queue gives its slot to the first waiter and
 * keeps `active` the same, so a new caller cannot take the slot first. An abort
 * removes a waiter from the queue and rejects with `LimiterAbortError`; its task
 * never starts. When the queue gets shorter, each waiter whose position changed
 * gets the new position through its `onQueued` listener.
 */
export function createLimiter(limit: () => number): Limiter {
	let active = 0;
	const waiting: Waiter[] = [];
	const capacity = () => Math.max(1, limit());
	const announcePositions = () => {
		waiting.forEach((waiter, index) => {
			if (waiter.position === index) return;
			waiter.position = index;
			try {
				waiter.onQueued?.(index);
			} catch {
				// a throwing listener must not leak a waiter or break the queue
			}
		});
	};
	const startWaiters = () => {
		let started = false;
		while (waiting.length > 0 && active < capacity()) {
			active++;
			waiting.shift()?.grant();
			started = true;
		}
		return started;
	};
	const release = () => {
		const next = waiting.length > 0 && active <= capacity() ? waiting.shift() : undefined;
		if (next)
			next.grant(); // the slot goes to the next waiter; `active` stays the same
		else active--;
		if (startWaiters() || next) announcePositions();
	};
	const acquire = (signal?: AbortSignal, onQueued?: QueuePositionListener): Promise<void> => {
		if (signal?.aborted) return Promise.reject(new LimiterAbortError());
		if (startWaiters()) announcePositions();
		if (waiting.length === 0 && active < capacity()) {
			active++;
			return Promise.resolve();
		}
		return new Promise<void>((resolve, reject) => {
			const onAbort = () => {
				const index = waiting.indexOf(waiter);
				if (index < 0) return;
				waiting.splice(index, 1);
				reject(new LimiterAbortError());
				announcePositions();
			};
			const waiter: Waiter = {
				grant: () => {
					signal?.removeEventListener("abort", onAbort);
					resolve();
				},
				onQueued,
				position: waiting.length,
			};
			waiting.push(waiter);
			signal?.addEventListener("abort", onAbort, { once: true });
			try {
				onQueued?.(waiter.position);
			} catch {
				// a throwing listener must not leak a waiter or break the queue
			}
		});
	};
	return async <T>(task: () => Promise<T>, signal?: AbortSignal, onQueued?: QueuePositionListener): Promise<T> => {
		await acquire(signal, onQueued);
		// The slot can arrive in the same tick as an abort: give it back unused.
		if (signal?.aborted) {
			release();
			throw new LimiterAbortError();
		}
		try {
			return await task();
		} finally {
			release();
		}
	};
}
