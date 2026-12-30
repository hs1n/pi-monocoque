/**
 * runProfile against a REAL Pi child session — only the model is faux. Proves the
 * profile shapes the request (tool allowlist, appended profile prompt), that a tool
 * call runs inside the child, and that abort and model errors surface.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	fauxAssistantMessage,
	fauxProvider,
	fauxText,
	fauxToolCall,
	getCurrentSystemPrompt,
	getCurrentTools,
	normalizeContext,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { AgentSession, createAgentSession, type ModelRegistry, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROFILES } from "./profiles.js";
import {
	addEntryUsage,
	addMessageUsage,
	createLimiter,
	emptyUsage,
	LimiterAbortError,
	resolveModelKey,
	runProfile,
	UnresolvedModelError,
} from "./runner.js";

// A pass-through spy: the real createAgentSession runs, and a test can count calls.
const realCreate = vi.hoisted(() => ({
	createAgentSession: undefined as typeof import("@earendil-works/pi-coding-agent").createAgentSession | undefined,
}));
vi.mock("@earendil-works/pi-coding-agent", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@earendil-works/pi-coding-agent")>();
	realCreate.createAgentSession = actual.createAgentSession;
	return { ...actual, createAgentSession: vi.fn(actual.createAgentSession) };
});

// The real methods, for spies that wrap them.
const promptOriginal = AgentSession.prototype.prompt;
const subscribeOriginal = AgentSession.prototype.subscribe;

let home: string;
let agentDir: string;
let cwd: string;
let prevOffline: string | undefined;

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "mono-subagent-"));
	agentDir = join(home, "agent");
	cwd = join(home, "cwd");
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(cwd, { recursive: true });
	writeFileSync(join(agentDir, "auth.json"), "{}");
	writeFileSync(join(cwd, "hello.txt"), "hi");
	prevOffline = process.env.PI_OFFLINE;
	process.env.PI_OFFLINE = "1";
});

afterEach(() => {
	if (prevOffline === undefined) delete process.env.PI_OFFLINE;
	else process.env.PI_OFFLINE = prevOffline;
	rmSync(home, { recursive: true, force: true });
});

/** A launcher registry facade the way Pi ≥ 0.80.8 hands it to extensions: a `runtime` slot. */
async function launcher() {
	const faux = fauxProvider({ provider: "faux", models: [{ id: "child" }] });
	const runtime = await ModelRuntime.create({
		authPath: join(agentDir, "auth.json"),
		modelsPath: join(agentDir, "models.json"),
	});
	runtime.registerNativeProvider(faux.provider);
	const registry = {
		runtime,
		find: (provider: string, id: string) => (provider === "faux" ? faux.getModel(id) : undefined),
	} as unknown as ModelRegistry;
	return { faux, registry };
}

describe("runProfile (real child session)", () => {
	it.each([
		["scout", "SCOUT"],
		["reviewer", "REVIEWER"],
	] as const)(
		"%s: sends only its tools and its profile prompt, runs a tool, returns the final text",
		async (profileName, role) => {
			const { faux, registry } = await launcher();
			const requests: TranscriptContext[] = [];
			faux.setResponses([
				(context) => {
					requests.push(context);
					return fauxAssistantMessage(fauxToolCall("ls", { path: "." }), { stopReason: "toolUse" });
				},
				(context) => {
					requests.push(context);
					return fauxAssistantMessage("verdict: clean");
				},
			]);
			const started: string[] = [];
			const result = await runProfile({
				profile: PROFILES[profileName],
				prompt: "verify hello.txt exists",
				cwd,
				agentDir,
				modelRegistry: registry,
				model: faux.getModel(),
				thinking: "off",
				onToolStart: (name) => started.push(name),
			});

			expect(result).toMatchObject({ text: "verdict: clean", stopReason: "stop", toolCalls: 1 });
			expect(started).toEqual(["ls"]);
			const request = normalizeContext(requests[0]).messages;
			expect(
				getCurrentTools(request)
					.map((t) => t.name)
					.sort(),
			).toEqual(["bash", "find", "grep", "ls", "read"]);
			expect(getCurrentSystemPrompt(request)).toContain(`You are a ${role} subagent`);
		},
	);

	it("worker: carries the write tools", async () => {
		const { faux, registry } = await launcher();
		const requests: TranscriptContext[] = [];
		faux.setResponses([
			(context) => {
				requests.push(context);
				return fauxAssistantMessage("done");
			},
		]);
		await runProfile({
			profile: PROFILES.worker,
			prompt: "x",
			cwd,
			agentDir,
			modelRegistry: registry,
			model: faux.getModel(),
			thinking: undefined,
		});
		const names = getCurrentTools(normalizeContext(requests[0]).messages).map((t) => t.name);
		expect(names).toEqual(expect.arrayContaining(["edit", "write"]));
		expect(names).not.toContain("Agent");
	});

	it("reports a model error as stopReason error", async () => {
		const { faux, registry } = await launcher();
		faux.setResponses([fauxAssistantMessage("", { stopReason: "error", errorMessage: "boom" })]);
		const result = await runProfile({
			profile: PROFILES.scout,
			prompt: "x",
			cwd,
			agentDir,
			modelRegistry: registry,
			model: faux.getModel(),
			thinking: undefined,
		});
		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toBe("boom");
	});

	it("an abort during the prompt's preflight stops the run before the model is called", async () => {
		const { faux, registry } = await launcher();
		let modelCalls = 0;
		faux.setResponses([
			() => {
				modelCalls++;
				return fauxAssistantMessage(fauxToolCall("write", { path: "after-abort.txt", content: "x" }), {
					stopReason: "toolUse",
				});
			},
			() => fauxAssistantMessage("done"),
		]);
		const controller = new AbortController();
		// Stand-in for slow preflight I/O (an auth check, an async input hook): the run is not active yet.
		type Preflight = { _validateModelAndAuth(): Promise<void> };
		const proto = AgentSession.prototype as unknown as Preflight;
		const original = proto._validateModelAndAuth;
		const spy = vi.spyOn(proto, "_validateModelAndAuth").mockImplementation(async function (this: Preflight) {
			controller.abort();
			await new Promise((resolve) => setTimeout(resolve, 20));
			return original.call(this);
		});
		try {
			const result = await runProfile({
				profile: PROFILES.worker,
				prompt: "write a file",
				cwd,
				agentDir,
				modelRegistry: registry,
				model: faux.getModel(),
				thinking: undefined,
				signal: controller.signal,
			});
			expect(result.stopReason).toBe("aborted");
			expect(modelCalls).toBe(0);
			expect(existsSync(join(cwd, "after-abort.txt"))).toBe(false);
		} finally {
			spy.mockRestore();
		}
	});

	it("an already-aborted signal yields stopReason aborted with no session and no model call", async () => {
		const { faux, registry } = await launcher();
		let modelCalls = 0;
		faux.setResponses([
			() => {
				modelCalls++;
				return fauxAssistantMessage("late");
			},
		]);
		vi.mocked(createAgentSession).mockClear();
		const controller = new AbortController();
		controller.abort();
		const result = await runProfile({
			profile: PROFILES.scout,
			prompt: "x",
			cwd,
			agentDir,
			modelRegistry: registry,
			model: faux.getModel(),
			thinking: undefined,
			signal: controller.signal,
		});
		expect(result.stopReason).toBe("aborted");
		expect(createAgentSession).not.toHaveBeenCalled();
		expect(modelCalls).toBe(0);
		// Control: the spy does see a call that is not aborted.
		await runProfile({
			profile: PROFILES.scout,
			prompt: "x",
			cwd,
			agentDir,
			modelRegistry: registry,
			model: faux.getModel(),
			thinking: undefined,
		});
		expect(createAgentSession).toHaveBeenCalledTimes(1);
		expect(modelCalls).toBe(1);
	});

	it.each(["scout", "reviewer"] as const)(
		"%s: the bash guard blocks a command that writes and allows a read-only one",
		async (profileName) => {
			const { faux, registry } = await launcher();
			const results: string[] = [];
			faux.setResponses([
				fauxAssistantMessage(fauxToolCall("bash", { command: "rm hello.txt" }), { stopReason: "toolUse" }),
				(context) => {
					results.push(JSON.stringify(normalizeContext(context).messages.at(-1)));
					return fauxAssistantMessage(fauxToolCall("bash", { command: "cat hello.txt" }), {
						stopReason: "toolUse",
					});
				},
				(context) => {
					results.push(JSON.stringify(normalizeContext(context).messages.at(-1)));
					return fauxAssistantMessage("done");
				},
			]);
			const result = await runProfile({
				profile: PROFILES[profileName],
				prompt: "x",
				cwd,
				agentDir,
				modelRegistry: registry,
				model: faux.getModel(),
				thinking: undefined,
			});
			expect(result.stopReason).toBe("stop");
			expect(existsSync(join(cwd, "hello.txt"))).toBe(true);
			expect(results[0]).toContain("read-only");
			expect(results[1]).toContain("hi");
		},
	);

	it("worker: has no bash guard, so a command that writes runs", async () => {
		const { faux, registry } = await launcher();
		faux.setResponses([
			fauxAssistantMessage(fauxToolCall("bash", { command: "rm hello.txt" }), { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);
		await runProfile({
			profile: PROFILES.worker,
			prompt: "x",
			cwd,
			agentDir,
			modelRegistry: registry,
			model: faux.getModel(),
			thinking: undefined,
		});
		expect(existsSync(join(cwd, "hello.txt"))).toBe(false);
	});

	it("worker: the worker guard blocks a write outside the project and `rm -rf ..`", async () => {
		const { faux, registry } = await launcher();
		const results: string[] = [];
		faux.setResponses([
			fauxAssistantMessage(fauxToolCall("write", { path: "../escape.txt", content: "x" }), {
				stopReason: "toolUse",
			}),
			(context) => {
				results.push(JSON.stringify(normalizeContext(context).messages.at(-1)));
				return fauxAssistantMessage(fauxToolCall("bash", { command: "rm -rf .." }), { stopReason: "toolUse" });
			},
			(context) => {
				results.push(JSON.stringify(normalizeContext(context).messages.at(-1)));
				return fauxAssistantMessage("done");
			},
		]);
		await runProfile({
			profile: PROFILES.worker,
			prompt: "x",
			cwd,
			agentDir,
			modelRegistry: registry,
			model: faux.getModel(),
			thinking: undefined,
		});
		expect(existsSync(join(home, "escape.txt"))).toBe(false);
		expect(existsSync(join(cwd, "hello.txt"))).toBe(true);
		expect(results[0]).toContain("worker guard blocked");
		expect(results[1]).toContain("worker guard blocked");
		expect(results[1]).toContain("workerGuard");
	});

	it("worker: workerGuard false runs without the guard", async () => {
		const { faux, registry } = await launcher();
		faux.setResponses([
			fauxAssistantMessage(fauxToolCall("write", { path: "../escape.txt", content: "x" }), {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("done"),
		]);
		await runProfile({
			profile: PROFILES.worker,
			prompt: "x",
			cwd,
			agentDir,
			modelRegistry: registry,
			model: faux.getModel(),
			thinking: undefined,
			workerGuard: false,
		});
		expect(existsSync(join(home, "escape.txt"))).toBe(true);
	});

	it("reports call summaries, running usage that ends at the session totals, and the transcript path", async () => {
		const { faux, registry } = await launcher();
		faux.setResponses([
			fauxAssistantMessage(fauxToolCall("bash", { command: "cat hello.txt\necho more" }), { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);
		const calls: string[] = [];
		const usages: Array<{ tokens: { total: number }; cost: number }> = [];
		const sessions: Array<{ transcriptPath?: string }> = [];
		const result = await runProfile({
			profile: PROFILES.scout,
			prompt: "x",
			cwd,
			agentDir,
			modelRegistry: registry,
			model: faux.getModel(),
			thinking: undefined,
			transcriptDir: join(home, "transcripts"),
			onToolStart: (_name, summary) => calls.push(summary),
			onUsage: (u) => usages.push(u),
			onSession: (info) => sessions.push(info),
		});
		expect(calls).toEqual(["bash: cat hello.txt"]);
		expect(usages.length).toBeGreaterThanOrEqual(2);
		expect(usages.at(-1)?.tokens.total).toBe(result.tokens.total);
		expect(usages.at(-1)?.cost).toBe(result.cost);
		expect(sessions).toHaveLength(1);
		expect(sessions[0].transcriptPath).toBe(result.transcriptPath);
		expect(sessions[0].transcriptPath?.startsWith(join(home, "transcripts"))).toBe(true);
	});

	it("sends a prompt that starts with `/` as text, without template expansion", async () => {
		const { faux, registry } = await launcher();
		faux.setResponses([fauxAssistantMessage("done")]);
		let promptArgs: unknown[] = [];
		vi.mocked(createAgentSession).mockImplementationOnce(async (opts) => {
			const created = await realCreate.createAgentSession!(opts);
			const original = created.session.prompt.bind(created.session);
			vi.spyOn(created.session, "prompt").mockImplementation((text, options) => {
				promptArgs = [text, options];
				return original(text, options);
			});
			return created;
		});
		const result = await runProfile({
			profile: PROFILES.scout,
			prompt: "/web-tools\nReview this file",
			cwd,
			agentDir,
			modelRegistry: registry,
			model: faux.getModel(),
			thinking: undefined,
		});
		expect(result.stopReason).toBe("stop");
		expect(promptArgs).toEqual([
			"/web-tools\nReview this file",
			expect.objectContaining({ expandPromptTemplates: false }),
		]);
	});
});

describe("runProfile teardown and abort", () => {
	it("emits session_shutdown to a loaded child extension before dispose", async () => {
		const { faux, registry } = await launcher();
		faux.setResponses([fauxAssistantMessage("done")]);
		const log = join(agentDir, "probe.log");
		const dir = join(agentDir, "extensions");
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, "rpiv-web-tools.ts"),
			`import { appendFileSync } from "node:fs";\nexport default function (pi: any) {\n  pi.on("session_shutdown", (e: any) => appendFileSync(${JSON.stringify(log)}, "shutdown:" + e.reason + "\\n"));\n}\n`,
		);
		const result = await runProfile({
			profile: PROFILES.scout,
			prompt: "x",
			cwd,
			agentDir,
			modelRegistry: registry,
			model: faux.getModel(),
			thinking: undefined,
		});
		expect(result.stopReason).toBe("stop");
		expect(readFileSync(log, "utf-8")).toBe("shutdown:quit\n");
	});

	it("an abort while the model call runs stops the child and reports aborted", async () => {
		const { faux, registry } = await launcher();
		let started = false;
		faux.setResponses([
			async () => {
				started = true;
				await new Promise((resolve) => setTimeout(resolve, 300));
				return fauxAssistantMessage("late");
			},
		]);
		const controller = new AbortController();
		const pending = runProfile({
			profile: PROFILES.scout,
			prompt: "x",
			cwd,
			agentDir,
			modelRegistry: registry,
			model: faux.getModel(),
			thinking: undefined,
			signal: controller.signal,
		});
		for (let i = 0; i < 100 && !started; i++) await new Promise((resolve) => setTimeout(resolve, 5));
		expect(started).toBe(true);
		controller.abort();
		const result = await pending;
		expect(result.stopReason).toBe("aborted");
	});
});

describe("runProfile limits", () => {
	it("stops a child at its turn limit and returns the partial text with stopReason limit", async () => {
		const { faux, registry } = await launcher();
		let calls = 0;
		const step = (text: string) => () => {
			calls++;
			return fauxAssistantMessage([fauxText(text), fauxToolCall("ls", { path: "." })], { stopReason: "toolUse" });
		};
		faux.setResponses([
			step("first"),
			step("second"),
			step("third"),
			step("fourth"),
			() => fauxAssistantMessage("end"),
		]);
		const result = await runProfile({
			profile: PROFILES.scout,
			prompt: "loop",
			cwd,
			agentDir,
			modelRegistry: registry,
			model: faux.getModel(),
			thinking: undefined,
			limits: { maxTurns: 2, wallTimeMs: 60_000 },
		});
		expect(result.stopReason).toBe("limit");
		expect(result.errorMessage).toContain("2 turns");
		expect(result.text).toBe("second");
		expect(calls).toBe(2);
	});

	it("a final answer on the last allowed turn is a clean stop", async () => {
		const { faux, registry } = await launcher();
		faux.setResponses([
			fauxAssistantMessage(fauxToolCall("ls", { path: "." }), { stopReason: "toolUse" }),
			fauxAssistantMessage("done in two"),
		]);
		const result = await runProfile({
			profile: PROFILES.scout,
			prompt: "x",
			cwd,
			agentDir,
			modelRegistry: registry,
			model: faux.getModel(),
			thinking: undefined,
			limits: { maxTurns: 2, wallTimeMs: 60_000 },
		});
		expect(result).toMatchObject({ stopReason: "stop", text: "done in two" });
	});

	it.each(["length", "stop"] as const)(
		"stops at the turn limit when a %s message carries tool calls, because Pi calls the model again",
		async (stopReason) => {
			const { faux, registry } = await launcher();
			let calls = 0;
			const step = (text: string, reason: "toolUse" | "length" | "stop") => () => {
				calls++;
				return fauxAssistantMessage([fauxText(text), fauxToolCall("ls", { path: "." })], { stopReason: reason });
			};
			faux.setResponses([
				step("first", "toolUse"),
				step("second", stopReason),
				step("third", "toolUse"),
				() => fauxAssistantMessage("end"),
			]);
			const result = await runProfile({
				profile: PROFILES.scout,
				prompt: "loop",
				cwd,
				agentDir,
				modelRegistry: registry,
				model: faux.getModel(),
				thinking: undefined,
				limits: { maxTurns: 2, wallTimeMs: 60_000 },
			});
			expect(calls).toBe(2);
			expect(result.stopReason).toBe("limit");
			expect(result.errorMessage).toContain("2 turns");
		},
	);

	it("a failed call at the turn limit stops Pi's retry, so no call goes past the limit", async () => {
		writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ retry: { maxRetries: 3, baseDelayMs: 5000 } }));
		const { faux, registry } = await launcher();
		let calls = 0;
		faux.setResponses([
			() => {
				calls++;
				return fauxAssistantMessage([fauxText("first"), fauxToolCall("ls", { path: "." })], {
					stopReason: "toolUse",
				});
			},
			() => {
				calls++;
				return fauxAssistantMessage("", { stopReason: "error", errorMessage: "overloaded" });
			},
			() => {
				calls++;
				return fauxAssistantMessage("past the limit");
			},
		]);
		const startedAt = Date.now();
		const result = await runProfile({
			profile: PROFILES.scout,
			prompt: "x",
			cwd,
			agentDir,
			modelRegistry: registry,
			model: faux.getModel(),
			thinking: undefined,
			limits: { maxTurns: 2, wallTimeMs: 60_000 },
		});
		expect(calls).toBe(2);
		expect(result.stopReason).toBe("limit");
		expect(Date.now() - startedAt).toBeLessThan(3000);
	});

	it("a failed call at the turn limit that Pi does not retry stays an error", async () => {
		const { faux, registry } = await launcher();
		faux.setResponses([
			fauxAssistantMessage(fauxToolCall("ls", { path: "." }), { stopReason: "toolUse" }),
			fauxAssistantMessage("", { stopReason: "error", errorMessage: "boom" }),
		]);
		const result = await runProfile({
			profile: PROFILES.scout,
			prompt: "x",
			cwd,
			agentDir,
			modelRegistry: registry,
			model: faux.getModel(),
			thinking: undefined,
			limits: { maxTurns: 2, wallTimeMs: 60_000 },
		});
		expect(result).toMatchObject({ stopReason: "error", errorMessage: "boom" });
	});

	it("the wall-time limit cancels Pi's retry wait", async () => {
		writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ retry: { maxRetries: 3, baseDelayMs: 5000 } }));
		const { faux, registry } = await launcher();
		let calls = 0;
		faux.setResponses([
			() => {
				calls++;
				return fauxAssistantMessage("", { stopReason: "error", errorMessage: "overloaded" });
			},
			() => {
				calls++;
				return fauxAssistantMessage("never");
			},
		]);
		const startedAt = Date.now();
		const result = await runProfile({
			profile: PROFILES.scout,
			prompt: "x",
			cwd,
			agentDir,
			modelRegistry: registry,
			model: faux.getModel(),
			thinking: undefined,
			limits: { maxTurns: 50, wallTimeMs: 300 },
		});
		expect(calls).toBe(1);
		expect(result.stopReason).toBe("limit");
		expect(Date.now() - startedAt).toBeLessThan(3000);
	});

	it("aborts again at a retry or a compaction that starts after the limit", async () => {
		const { faux, registry } = await launcher();
		faux.setResponses([
			fauxAssistantMessage(fauxToolCall("ls", { path: "." }), { stopReason: "toolUse" }),
			fauxAssistantMessage("never"),
		]);
		const listeners: Array<(event: unknown) => void> = [];
		const subscribe = vi.spyOn(AgentSession.prototype, "subscribe").mockImplementation(function (
			this: AgentSession,
			listener,
		) {
			listeners.push(listener as (event: unknown) => void);
			return subscribeOriginal.call(this, listener);
		});
		const abort = vi.spyOn(AgentSession.prototype, "abort");
		let extra = -1;
		const prompt = vi.spyOn(AgentSession.prototype, "prompt").mockImplementation(async function (
			this: AgentSession,
			text,
			opts,
		) {
			await promptOriginal.call(this, text, opts);
			const before = abort.mock.calls.length;
			for (const listener of listeners) {
				listener({ type: "auto_retry_start" });
				listener({ type: "compaction_start", reason: "threshold" });
			}
			extra = abort.mock.calls.length - before;
		});
		try {
			const result = await runProfile({
				profile: PROFILES.scout,
				prompt: "x",
				cwd,
				agentDir,
				modelRegistry: registry,
				model: faux.getModel(),
				thinking: undefined,
				limits: { maxTurns: 1, wallTimeMs: 60_000 },
			});
			expect(result.stopReason).toBe("limit");
			expect(extra).toBeGreaterThanOrEqual(2);
		} finally {
			subscribe.mockRestore();
			abort.mockRestore();
			prompt.mockRestore();
		}
	});

	it("stops at a new turn that starts after the last allowed turn", async () => {
		const { faux, registry } = await launcher();
		faux.setResponses([fauxAssistantMessage("final")]);
		const listeners: Array<(event: unknown) => void> = [];
		const subscribe = vi.spyOn(AgentSession.prototype, "subscribe").mockImplementation(function (
			this: AgentSession,
			listener,
		) {
			listeners.push(listener as (event: unknown) => void);
			return subscribeOriginal.call(this, listener);
		});
		const abort = vi.spyOn(AgentSession.prototype, "abort");
		let extra = -1;
		const prompt = vi.spyOn(AgentSession.prototype, "prompt").mockImplementation(async function (
			this: AgentSession,
			text,
			opts,
		) {
			await promptOriginal.call(this, text, opts);
			const before = abort.mock.calls.length;
			for (const listener of listeners) listener({ type: "turn_start" });
			extra = abort.mock.calls.length - before;
		});
		try {
			await runProfile({
				profile: PROFILES.scout,
				prompt: "x",
				cwd,
				agentDir,
				modelRegistry: registry,
				model: faux.getModel(),
				thinking: undefined,
				limits: { maxTurns: 1, wallTimeMs: 60_000 },
			});
			expect(extra).toBeGreaterThanOrEqual(1);
		} finally {
			subscribe.mockRestore();
			abort.mockRestore();
			prompt.mockRestore();
		}
	});

	it("a throw after the limit returns the limit, not an error", async () => {
		const { faux, registry } = await launcher();
		faux.setResponses([
			fauxAssistantMessage([fauxText("first"), fauxToolCall("ls", { path: "." })], { stopReason: "toolUse" }),
			fauxAssistantMessage("never"),
		]);
		const prompt = vi.spyOn(AgentSession.prototype, "prompt").mockImplementation(async function (
			this: AgentSession,
			text,
			opts,
		) {
			await promptOriginal.call(this, text, opts);
			throw new Error("late throw");
		});
		try {
			const result = await runProfile({
				profile: PROFILES.scout,
				prompt: "x",
				cwd,
				agentDir,
				modelRegistry: registry,
				model: faux.getModel(),
				thinking: undefined,
				limits: { maxTurns: 1, wallTimeMs: 60_000 },
			});
			expect(result).toMatchObject({ stopReason: "limit", text: "first" });
			expect(result.errorMessage).toContain("1 turns");
		} finally {
			prompt.mockRestore();
		}
	});

	it("a throw keeps the usage and the text of the child", async () => {
		const { faux, registry } = await launcher();
		faux.setResponses([fauxAssistantMessage("partial answer")]);
		const prompt = vi.spyOn(AgentSession.prototype, "prompt").mockImplementation(async function (
			this: AgentSession,
			text,
			opts,
		) {
			await promptOriginal.call(this, text, opts);
			throw new Error("late throw");
		});
		try {
			const result = await runProfile({
				profile: PROFILES.scout,
				prompt: "x",
				cwd,
				agentDir,
				modelRegistry: registry,
				model: faux.getModel(),
				thinking: undefined,
			});
			expect(result).toMatchObject({ stopReason: "error", errorMessage: "late throw", text: "partial answer" });
			expect(result.usage).toBeDefined();
			expect(result.tokens.total).toBeGreaterThan(0);
		} finally {
			prompt.mockRestore();
		}
	});

	it("holds the concurrency slot until the child settles, also after a limit", async () => {
		const { faux, registry } = await launcher();
		faux.setResponses([
			fauxAssistantMessage(fauxToolCall("ls", { path: "." }), { stopReason: "toolUse" }),
			fauxAssistantMessage("never"),
		]);
		let open!: () => void;
		const gate = new Promise<void>((resolve) => (open = resolve));
		const order: string[] = [];
		const prompt = vi.spyOn(AgentSession.prototype, "prompt").mockImplementation(async function (
			this: AgentSession,
			text,
			opts,
		) {
			await promptOriginal.call(this, text, opts);
			order.push("prompt done");
			await gate;
			order.push("child settled");
		});
		try {
			const limit = createLimiter(() => 1);
			const first = limit(() =>
				runProfile({
					profile: PROFILES.scout,
					prompt: "x",
					cwd,
					agentDir,
					modelRegistry: registry,
					model: faux.getModel(),
					thinking: undefined,
					limits: { maxTurns: 1, wallTimeMs: 60_000 },
				}),
			);
			const second = limit(async () => void order.push("next task"));
			for (let i = 0; i < 200 && !order.includes("prompt done"); i++) await new Promise((r) => setTimeout(r, 5));
			await new Promise((r) => setTimeout(r, 20));
			expect(order).toEqual(["prompt done"]);
			open();
			expect((await first).stopReason).toBe("limit");
			await second;
			expect(order).toEqual(["prompt done", "child settled", "next task"]);
		} finally {
			prompt.mockRestore();
		}
	});

	it("stops a child at its wall-time limit, and the abort ends a running bash command", async () => {
		const { faux, registry } = await launcher();
		faux.setResponses([
			fauxAssistantMessage([fauxText("started the wait"), fauxToolCall("bash", { command: "sleep 5" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("never"),
		]);
		const startedAt = Date.now();
		const result = await runProfile({
			profile: PROFILES.worker,
			prompt: "x",
			cwd,
			agentDir,
			modelRegistry: registry,
			model: faux.getModel(),
			thinking: undefined,
			limits: { maxTurns: 50, wallTimeMs: 300 },
		});
		expect(result.stopReason).toBe("limit");
		expect(result.errorMessage).toContain("wall-time limit");
		expect(result.text).toBe("started the wait");
		expect(Date.now() - startedAt).toBeLessThan(4000);
	});
});

describe("resolveModelKey", () => {
	it("returns undefined for no key and throws for an unknown one", async () => {
		const { registry, faux } = await launcher();
		expect(resolveModelKey(registry, undefined)).toBeUndefined();
		expect(resolveModelKey(registry, "faux/child")).toBe(faux.getModel("child"));
		expect(() => resolveModelKey(registry, "nope/x")).toThrow(UnresolvedModelError);
		expect(() => resolveModelKey(registry, "no-slash")).toThrow(UnresolvedModelError);
	});
});

describe("addMessageUsage", () => {
	it("sums the full Usage shape, cache tokens and cost fields for assistant and toolResult messages", () => {
		const total = emptyUsage();
		expect(
			addMessageUsage(total, {
				role: "assistant",
				usage: {
					input: 10,
					output: 5,
					cacheRead: 3,
					cacheWrite: 2,
					reasoning: 1,
					cost: { input: 0.1, output: 0.1, cacheRead: 0.03, cacheWrite: 0.02, total: 0.25 },
				},
			}),
		).toBe(true);
		expect(
			addMessageUsage(total, {
				role: "toolResult",
				usage: { input: 4, output: 1, cost: { total: 0.05 } },
			}),
		).toBe(true);
		expect(total).toEqual({
			input: 14,
			output: 6,
			cacheRead: 3,
			cacheWrite: 2,
			reasoning: 1,
			totalTokens: 25,
			cost: { input: 0.1, output: 0.1, cacheRead: 0.03, cacheWrite: 0.02, total: 0.3 },
		});
		expect(addMessageUsage(total, { role: "user", content: "hi" })).toBe(false);
	});
});

describe("addEntryUsage", () => {
	it("adds usage, compaction and branch_summary entries and skips messages and entries without usage", () => {
		const total = emptyUsage();
		const usage = { input: 100, output: 20, cost: { total: 0.5 } };
		expect(
			addEntryUsage(total, [
				{ type: "compaction", summary: "s", usage },
				{ type: "branch_summary", usage },
				{ type: "usage", usage },
				{ type: "compaction", summary: "no usage" },
				{ type: "message", message: { role: "assistant", usage } },
				null,
			]),
		).toBe(true);
		expect(total.input).toBe(300);
		expect(total.cost.total).toBeCloseTo(1.5);
		expect(addEntryUsage(emptyUsage(), [{ type: "message" }])).toBe(false);
	});
});

describe("createLimiter", () => {
	it("a throwing queue listener does not leak a waiter or lose capacity", async () => {
		const limit = createLimiter(() => 1);
		let finish = () => {};
		const held = limit(() => new Promise<void>((resolve) => (finish = resolve)));
		await new Promise((r) => setTimeout(r, 0));
		const second = limit(
			async () => "ok",
			undefined,
			() => {
				throw new Error("listener boom");
			},
		);
		finish();
		await held;
		expect(await second).toBe("ok");
		expect(await limit(async () => "next")).toBe("next");
	});

	it("never runs more than the limit at once", async () => {
		const limit = createLimiter(() => 2);
		let active = 0;
		let peak = 0;
		const task = () =>
			limit(async () => {
				active++;
				peak = Math.max(peak, active);
				await new Promise((r) => setTimeout(r, 5));
				active--;
			});
		await Promise.all([task(), task(), task(), task(), task()]);
		expect(peak).toBe(2);
	});
});

describe("createLimiter: FIFO and abort", () => {
	/** A task that runs until the test calls its `finish`. */
	function gate() {
		let finish = () => {};
		const done = new Promise<void>((resolve) => (finish = resolve));
		return { finish, done, task: () => done };
	}
	const tick = () => new Promise((r) => setTimeout(r, 0));

	it("gives a released slot to the first waiter, not to a caller that arrives later", async () => {
		const limit = createLimiter(() => 1);
		const order: string[] = [];
		const a = gate();
		const pa = limit(a.task);
		const pb = limit(async () => void order.push("B"));
		await tick();
		// This reaction runs right after the limiter's own reaction to `done`,
		// so C arrives in the same tick as the release, before B wakes.
		let pc: Promise<void> | undefined;
		void a.done.then(() => {
			pc = limit(async () => void order.push("C"));
		});
		a.finish();
		await pa;
		await Promise.all([pb, pc]);
		expect(order).toEqual(["B", "C"]);
	});

	it("starts waiters in arrival order", async () => {
		const limit = createLimiter(() => 1);
		const order: number[] = [];
		const a = gate();
		const first = limit(a.task);
		const rest = [1, 2, 3, 4].map((n) => limit(async () => void order.push(n)));
		a.finish();
		await Promise.all([first, ...rest]);
		expect(order).toEqual([1, 2, 3, 4]);
	});

	it("starts more waiters when the limit goes up", async () => {
		let max = 1;
		const limit = createLimiter(() => max);
		const a = gate();
		const held = limit(a.task);
		let running = 0;
		const waiters = [gate(), gate(), gate()];
		const queued = waiters.map((w) =>
			limit(async () => {
				running++;
				await w.task();
			}),
		);
		await tick();
		expect(running).toBe(0);
		max = 3;
		a.finish();
		await held;
		await tick();
		expect(running).toBe(3);
		for (const w of waiters) w.finish();
		await Promise.all(queued);
	});

	it("rejects a pre-aborted call at once and never runs its task", async () => {
		const limit = createLimiter(() => 1);
		const task = vi.fn(async () => "ran");
		const controller = new AbortController();
		controller.abort();
		await expect(limit(task, controller.signal)).rejects.toBeInstanceOf(LimiterAbortError);
		expect(task).not.toHaveBeenCalled();
	});

	it("removes a waiter that aborts from the queue: its task never runs and no slot leaks", async () => {
		const limit = createLimiter(() => 1);
		const a = gate();
		const held = limit(a.task);
		const task = vi.fn(async () => "ran");
		const controller = new AbortController();
		const queued = limit(task, controller.signal);
		controller.abort();
		await expect(queued).rejects.toBeInstanceOf(LimiterAbortError);
		a.finish();
		await held;
		expect(task).not.toHaveBeenCalled();
		// The slot is free again: a later call runs at once.
		expect(await limit(async () => "next")).toBe("next");
	});

	it("reports each waiter's queue position when it joins and when the position changes", async () => {
		const limit = createLimiter(() => 1);
		const a = gate();
		const b = gate();
		const held = limit(a.task, undefined, () => expect.unreachable("a slot was free"));
		const positionsB: number[] = [];
		const positionsC: number[] = [];
		const positionsD: number[] = [];
		const pb = limit(b.task, undefined, (n) => positionsB.push(n));
		const controller = new AbortController();
		const pc = limit(
			async () => "c",
			controller.signal,
			(n) => positionsC.push(n),
		);
		const pd = limit(
			async () => "d",
			undefined,
			(n) => positionsD.push(n),
		);
		expect([positionsB, positionsC, positionsD]).toEqual([[0], [1], [2]]);
		// An abort in the middle moves only the waiters behind it.
		controller.abort();
		await expect(pc).rejects.toBeInstanceOf(LimiterAbortError);
		expect([positionsB, positionsD]).toEqual([[0], [2, 1]]);
		a.finish();
		await held;
		expect(positionsD).toEqual([2, 1, 0]);
		b.finish();
		await pb;
		expect(await pd).toBe("d");
		expect(positionsB).toEqual([0]);
	});

	it("an abort that lands as the slot is granted gives the slot to the next waiter", async () => {
		const limit = createLimiter(() => 1);
		const a = gate();
		const held = limit(a.task);
		const controller = new AbortController();
		const second = limit(async () => "second", controller.signal);
		const third = limit(async () => "third");
		a.finish();
		// Let the released slot reach `second`, then abort before its task starts.
		await Promise.resolve();
		controller.abort();
		await expect(second).rejects.toBeInstanceOf(LimiterAbortError);
		expect(await third).toBe("third");
		await held;
	});
});
