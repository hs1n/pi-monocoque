/**
 * runner — run one PDCA role as a child `AgentSession` and return its final text.
 *
 * The child is in-memory (no session file), shares the launcher's model services
 * (`childModelServices`), and loads only the extensions its role names, so it
 * never carries this package's `Agent` tool: one level of dispatch, no recursion.
 * Skills, prompt templates and themes are not loaded; project context files
 * (AGENTS.md and friends) are, because a child needs the project's rules.
 *
 * Teardown emits `session_shutdown` before `dispose()`, so a loaded extension
 * runs its cleanup; `dispose()` alone never fires it.
 */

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
import type { ThinkingLevel } from "./config.js";
import { childModelServices } from "./pi-compat.js";
import type { RoleSpec } from "./roles.js";

export interface RunRoleOptions {
	role: RoleSpec;
	prompt: string;
	cwd: string;
	modelRegistry: ModelRegistry;
	/** Already resolved; undefined ⇒ the host default. */
	model: Model<any> | undefined;
	thinking: ThinkingLevel | undefined;
	signal?: AbortSignal;
	/** Called with the name of each tool the child starts. */
	onToolStart?: (toolName: string) => void;
	/** Test seam: the agent dir the child's resource loader reads. */
	agentDir?: string;
}

export interface RunRoleResult {
	text: string;
	/** `stop` on a clean finish; `aborted`, `error` or `length` otherwise. */
	stopReason: string;
	errorMessage?: string;
	toolCalls: number;
	tokens: { input: number; output: number; total: number };
	cost: number;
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

/** Keep only the extensions the role names, matched on the resolved path. */
export function filterExtensions(role: RoleSpec, base: LoadExtensionsResult): LoadExtensionsResult {
	return {
		...base,
		extensions: base.extensions.filter((ext) => role.extensions.some((re) => re.test(ext.resolvedPath ?? ""))),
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

export async function runRole(options: RunRoleOptions): Promise<RunRoleResult> {
	const { role, cwd } = options;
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
		extensionsOverride: (base) => filterExtensions(role, base),
		appendSystemPromptOverride: (base) => [...base, role.prompt],
	});
	await resourceLoader.reload();

	const { session } = await createAgentSession({
		cwd,
		agentDir,
		...childModelServices(options.modelRegistry),
		resourceLoader,
		settingsManager,
		sessionManager: SessionManager.inMemory(cwd),
		model: options.model,
		thinkingLevel: options.thinking,
		tools: [...role.tools],
	});

	const onAbort = () => void session.abort();
	if (options.signal?.aborted) onAbort();
	options.signal?.addEventListener("abort", onAbort, { once: true });
	const unsubscribe = session.subscribe((event) => {
		if (event.type === "tool_execution_start") options.onToolStart?.(event.toolName);
	});
	try {
		await session.bindExtensions({});
		// prompt() resolves on abort too: the SDK records stopReason "aborted".
		await session.prompt(options.prompt);
		const last = lastAssistant(session);
		const stats = session.getSessionStats();
		return {
			text: session.getLastAssistantText() ?? "",
			stopReason: options.signal?.aborted ? "aborted" : (last?.stopReason ?? "error"),
			errorMessage: last?.errorMessage,
			toolCalls: stats.toolCalls,
			tokens: { input: stats.tokens.input, output: stats.tokens.output, total: stats.tokens.total },
			cost: stats.cost,
		};
	} finally {
		unsubscribe();
		options.signal?.removeEventListener("abort", onAbort);
		await teardown(session);
	}
}

/** A counting semaphore: at most `limit()` holders at once. `limit` is read per acquire. */
export function createLimiter(limit: () => number): <T>(task: () => Promise<T>) => Promise<T> {
	let active = 0;
	const waiting: Array<() => void> = [];
	const release = () => {
		active--;
		waiting.shift()?.();
	};
	return async <T>(task: () => Promise<T>): Promise<T> => {
		while (active >= Math.max(1, limit())) {
			await new Promise<void>((resolve) => waiting.push(resolve));
		}
		active++;
		try {
			return await task();
		} finally {
			release();
		}
	};
}
