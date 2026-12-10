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
 */

import { accessSync, constants, existsSync, mkdirSync } from "node:fs";
import type { Model } from "@earendil-works/pi-ai";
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
import { parseModelKey } from "@hs1n/rpiv-config";
import { BASH_GUARD_EXTENSION_NAME, readOnlyBashGuard } from "./bash-guard.js";
import { type Brief, briefPromptSection } from "./briefs.js";
import type { ThinkingLevel } from "./config.js";
import { childModelServices } from "./pi-compat.js";
import type { ProfileSpec } from "./profiles.js";

export interface RunProfileOptions {
	profile: ProfileSpec;
	prompt: string;
	/** A brief whose body goes into the system prompt after the profile prompt. */
	brief?: Pick<Brief, "name" | "body">;
	cwd: string;
	modelRegistry: ModelRegistry;
	/** Already resolved; undefined ⇒ the host default. */
	model: Model<any> | undefined;
	thinking: ThinkingLevel | undefined;
	signal?: AbortSignal;
	/** Called with the name of each tool the child starts. */
	onToolStart?: (toolName: string) => void;
	/** Write the child's session file into this folder. Absent ⇒ no file. */
	transcriptDir?: string;
	/** The parent's session file, for the `parentSession` field of the child's header. */
	parentSessionFile?: string;
	/** Test seam: the agent dir the child's resource loader reads. */
	agentDir?: string;
}

export interface RunProfileResult {
	text: string;
	/** `stop` on a clean finish; `aborted`, `error` or `length` otherwise. */
	stopReason: string;
	errorMessage?: string;
	toolCalls: number;
	tokens: { input: number; output: number; total: number };
	cost: number;
	/** The child's session file, when it exists on disk. */
	transcriptPath?: string;
}

/** A model key in `models.json` that the launcher's registry does not know. */
export class UnresolvedModelError extends Error {
	constructor(readonly key: string) {
		super(
			`model "${key}" is not available on this Pi host — expected "provider/model-id" for a known model; check models.json (/mono-models)`,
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

const BASH_GUARD_PATH = `<inline:${BASH_GUARD_EXTENSION_NAME}>`;

/**
 * Keep only the extensions the profile names, matched on the resolved path,
 * plus the bash guard of a read-only profile. The guard is an inline extension,
 * so no profile pattern matches its path; without this exception it would be dropped.
 */
export function filterExtensions(profile: ProfileSpec, base: LoadExtensionsResult): LoadExtensionsResult {
	const keep = (path: string) =>
		(profile.readOnlyBash && path === BASH_GUARD_PATH) || profile.extensions.some((re) => re.test(path));
	return {
		...base,
		extensions: base.extensions.filter((ext) => keep(ext.resolvedPath ?? "")),
	};
}

interface AssistantLike {
	role: "assistant";
	stopReason?: string;
	errorMessage?: string;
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

/** True when `dir` exists (or can be made) and the process can write to it. */
function writableDir(dir: string): boolean {
	try {
		mkdirSync(dir, { recursive: true });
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
	// A fresh loader per child: a loader's extension runtime must not be shared
	// between concurrent children.
	const resourceLoader = new DefaultResourceLoader({
		cwd,
		agentDir,
		settingsManager,
		noSkills: true,
		noPromptTemplates: true,
		noThemes: true,
		extensionFactories: profile.readOnlyBash ? [readOnlyBashGuard(profile.name)] : [],
		extensionsOverride: (base) => filterExtensions(profile, base),
		appendSystemPromptOverride: (base) => [
			...base,
			profile.prompt,
			...(options.brief ? [briefPromptSection(options.brief)] : []),
		],
	});
	await resourceLoader.reload();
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

	const onAbort = () => void session.abort();
	signal?.addEventListener("abort", onAbort, { once: true });
	const unsubscribe = session.subscribe((event) => {
		if (event.type === "tool_execution_start") options.onToolStart?.(event.toolName);
	});
	try {
		await session.bindExtensions({});
		if (signal?.aborted) return abortedResult();
		// prompt() resolves on abort too: the SDK records stopReason "aborted".
		await session.prompt(options.prompt);
		const last = lastAssistant(session);
		const stats = session.getSessionStats();
		return {
			text: session.getLastAssistantText() ?? "",
			stopReason: signal?.aborted ? "aborted" : (last?.stopReason ?? "error"),
			errorMessage: last?.errorMessage,
			toolCalls: stats.toolCalls,
			tokens: { input: stats.tokens.input, output: stats.tokens.output, total: stats.tokens.total },
			cost: stats.cost,
			...transcriptPath(session),
		};
	} finally {
		unsubscribe();
		signal?.removeEventListener("abort", onAbort);
		await teardown(session);
	}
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
			waiter.onQueued?.(index);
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
			onQueued?.(waiter.position);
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
