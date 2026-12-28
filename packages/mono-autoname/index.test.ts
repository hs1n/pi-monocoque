import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createMockCtx, createMockPi } from "@hs1n/rpiv-test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import autoname from "./index.js";
import { titleRequest } from "./title.js";

const CONFIG_PATH = join(process.env.HOME!, ".config", "mono-autoname", "config.json");
const model = { provider: "test", id: "m" } as never;

function response(text: string, overrides: Record<string, unknown> = {}) {
	return {
		role: "assistant",
		content: text === "" ? [] : [{ type: "text", text }],
		stopReason: "stop",
		provider: "test",
		model: "m",
		usage: { input: 10, output: 5, cost: { total: 0.001 } },
		...overrides,
	} as never;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

interface SetupOptions {
	reply?: (...args: any[]) => Promise<unknown>;
	name?: string;
	sessionId?: string;
	withModel?: boolean;
}

function setup(options: SetupOptions = {}) {
	let name = options.name;
	const setName = vi.fn((next: string) => {
		name = next;
	});
	const getSessionName = vi.fn(() => name);
	const { pi, captured } = createMockPi({ setSessionName: setName, getSessionName });
	autoname(pi);
	const completeSimple = vi.fn(options.reply ?? (async () => response("Fix login bug")));
	const ctx = createMockCtx({
		hasUI: true,
		mode: "tui",
		model: options.withModel === false ? undefined : model,
		sessionId: options.sessionId ?? "sess1",
	}) as never as Record<string, unknown> & {
		modelRegistry: object;
		sessionManager: { getSessionId(): string };
	};
	Object.defineProperty(ctx.modelRegistry, "runtime", {
		value: { completeSimple },
		configurable: true,
	});
	const emit = async (event: string, payload: Record<string, unknown>, target: unknown = ctx) => {
		for (const handler of captured.events.get(event) ?? [])
			await handler({ type: event, ...payload }, target as never);
	};
	const input = (text: string, target: unknown = ctx) => emit("input", { text, source: "interactive" }, target);
	return {
		pi,
		captured,
		ctx,
		completeSimple,
		setName,
		getSessionName,
		input,
		emit,
		setExternalName: (next: string | undefined) => {
			name = next;
		},
		name: () => name,
	};
}

beforeEach(() => {
	rmSync(CONFIG_PATH, { force: true });
});

afterEach(() => {
	rmSync(CONFIG_PATH, { force: true });
});

describe("mono-autoname extension", () => {
	it("registers the input and session lifecycle hooks", () => {
		const { captured } = setup();
		expect(captured.events.get("input")).toHaveLength(1);
		expect(captured.events.get("session_start")).toHaveLength(1);
		expect(captured.events.get("session_shutdown")).toHaveLength(1);
	});

	it("names a prompt that says little from the reply when its run ends", async () => {
		const { input, emit, completeSimple, setName } = setup({ reply: async () => response("改用 SQLite 存 session") });

		await input("繼續");
		await tick();
		expect(completeSimple).not.toHaveBeenCalled();
		expect(setName).not.toHaveBeenCalled();

		await emit("agent_end", {
			messages: [
				{ role: "user", content: [{ type: "text", text: "繼續" }] },
				{ role: "assistant", content: [{ type: "text", text: "Moving the session store to SQLite." }] },
			],
		});
		await vi.waitFor(() => expect(setName).toHaveBeenCalledWith("改用 SQLite 存 session"));
		const [, context] = completeSimple.mock.calls[0] as unknown as [
			unknown,
			{ messages: Array<{ content: string }> },
		];
		expect(context.messages[0].content).toBe(titleRequest("繼續", "Moving the session store to SQLite."));

		// One attempt: a later run does not name again.
		await emit("agent_end", { messages: [] });
		expect(completeSimple).toHaveBeenCalledTimes(1);
	});

	it("drops a held prompt when the session was named or switched before its run ended", async () => {
		const named = setup();
		await named.input("看一下");
		named.setExternalName("manual");
		await named.emit("agent_end", { messages: [] });
		expect(named.completeSimple).not.toHaveBeenCalled();

		const switched = setup();
		await switched.input("看一下");
		await switched.emit("session_start", {});
		await switched.emit("agent_end", { messages: [] });
		expect(switched.completeSimple).not.toHaveBeenCalled();
	});

	it("names an unnamed session from the model reply and records usage", async () => {
		const { input, completeSimple, setName, captured } = setup({
			reply: async () => response("Title: 修正登入流程。"),
		});

		await input("幫我修正登入問題\n還有測試");
		await vi.waitFor(() => expect(setName).toHaveBeenCalledWith("修正登入流程"));

		expect(completeSimple).toHaveBeenCalledTimes(1);
		const [calledModel, context, options] = completeSimple.mock.calls[0] as unknown as [
			unknown,
			{ systemPrompt: string; messages: Array<{ role: string; content: string }>; tools: unknown[] },
			{ sessionId: string; maxTokens: number; signal: AbortSignal },
		];
		expect(calledModel).toBe(model);
		expect(context.messages[0]).toMatchObject({ role: "user", content: titleRequest("幫我修正登入問題\n還有測試") });
		expect(options).toMatchObject({ sessionId: "sess1-autoname", maxTokens: 256 });
		expect(options.signal).toBeInstanceOf(AbortSignal);
		expect(captured.usage).toEqual([
			{
				kind: "autoname",
				provider: "test",
				model: "m",
				usage: { input: 10, output: 5, cost: { total: 0.001 } },
				note: "session title",
			},
		]);
	});

	it("does not touch a session that already has a name", async () => {
		const { input, completeSimple, setName } = setup({ name: "手動命名" });

		await input("build the new task");
		await tick();

		expect(setName).not.toHaveBeenCalled();
		expect(completeSimple).not.toHaveBeenCalled();
	});

	it("skips naming when disabled in the config file", async () => {
		mkdirSync(dirname(CONFIG_PATH), { recursive: true });
		writeFileSync(CONFIG_PATH, JSON.stringify({ enabled: false }), "utf-8");
		const { input, completeSimple, setName } = setup();

		await input("fix the parser task");
		await tick();

		expect(setName).not.toHaveBeenCalled();
		expect(completeSimple).not.toHaveBeenCalled();
	});

	it("ignores empty prompts and names each session at most once", async () => {
		const { input, completeSimple, setName, emit, setExternalName: setupName, captured } = setup();

		await input("   ");
		await tick();
		expect(completeSimple).not.toHaveBeenCalled();

		for (const handler of captured.events.get("input") ?? []) {
			await handler(
				{ type: "input", text: "extension prompt", source: "extension" },
				createMockCtx({ model, sessionId: "ext" }) as never,
			);
		}
		await tick();
		expect(completeSimple).not.toHaveBeenCalled();

		await input("the first prompt goes here");
		await vi.waitFor(() => expect(setName).toHaveBeenCalledWith("Fix login bug"));
		await input("the second prompt goes here");
		await tick();
		expect(completeSimple).toHaveBeenCalledTimes(1);

		const nextCtx = createMockCtx({ model, sessionId: "sess2" }) as never as Record<string, unknown> & {
			modelRegistry: object;
		};
		Object.defineProperty(nextCtx.modelRegistry, "runtime", {
			value: { completeSimple: vi.fn(async () => response("Second session")) },
			configurable: true,
		});
		await emit("session_start", { reason: "new" }, nextCtx);
		// A new session starts unnamed on the host.
		setupName(undefined);
		await input("start a fresh task", nextCtx);
		await vi.waitFor(() => expect(setName).toHaveBeenLastCalledWith("Second session"));
	});

	it("does not overwrite a manual name set while the side call is in flight", async () => {
		let resolveCall: ((value: unknown) => void) | undefined;
		const { input, completeSimple, setName, setExternalName } = setup({
			reply: () =>
				new Promise((resolve) => {
					resolveCall = resolve;
				}),
		});

		await input("fix the parser task");
		await vi.waitFor(() => expect(completeSimple).toHaveBeenCalledTimes(1));
		setExternalName("手動命名");
		resolveCall?.(response("Auto title"));
		await tick();

		expect(setName).not.toHaveBeenCalled();
	});

	it("aborts an in-flight title call and drops its result on session switch or shutdown", async () => {
		let resolveCall: ((value: unknown) => void) | undefined;
		const { input, completeSimple, setName, emit } = setup({
			reply: (_model, _context, options) => {
				const signal = (options as { signal?: AbortSignal }).signal;
				return new Promise((resolve) => {
					resolveCall = (value) => {
						expect(signal?.aborted).toBe(true);
						resolve(value);
					};
				});
			},
		});

		await input("fix the parser task");
		await vi.waitFor(() => expect(completeSimple).toHaveBeenCalledTimes(1));
		await emit("session_start", { reason: "resume" });
		resolveCall?.(response("Old title"));
		await tick();

		expect(setName).not.toHaveBeenCalled();

		// After the reset the same session can be named again.
		await input("build the new task");
		await vi.waitFor(() => expect(completeSimple).toHaveBeenCalledTimes(2));
		await emit("session_shutdown", { reason: "reload" });
		resolveCall?.(response("Late title"));
		await tick();
		expect(setName).not.toHaveBeenCalled();
	});

	it("falls back to the first prompt line when no model is selected", async () => {
		const { input, completeSimple, setName, captured } = setup({ withModel: false });

		await input("\n  整理狀態列文件。\n更多內文");
		await vi.waitFor(() => expect(setName).toHaveBeenCalledWith("整理狀態列文件"));

		expect(completeSimple).not.toHaveBeenCalled();
		expect(captured.usage).toEqual([]);
	});

	it("waits past a slash command for a prompt that says what the task is", async () => {
		const { input, completeSimple, setName } = setup({ withModel: false });

		await input("/skill:grilling the plan");
		await input("/reload");
		expect(completeSimple).not.toHaveBeenCalled();
		expect(setName).not.toHaveBeenCalled();

		await input("修好登入錯誤和測試流程");
		await vi.waitFor(() => expect(setName).toHaveBeenCalledWith("修好登入錯誤和測試流程"));
	});

	it("names a session from a prompt that starts with a path", async () => {
		const { input, setName } = setup({ withModel: false });
		await input("/var/log/app.log shows a crash");
		await vi.waitFor(() => expect(setName).toHaveBeenCalledWith("/var/log/app.log shows a crash"));
	});

	it("falls back when the side call errors or throws", async () => {
		const errored = setup({
			reply: async () => response("", { stopReason: "error", errorMessage: "rate limited" }),
		});
		await errored.input("Fix the parser crash on empty input");
		await vi.waitFor(() => expect(errored.setName).toHaveBeenCalledWith("Fix the parser crash on empty input"));
		expect(errored.captured.usage).toHaveLength(1);

		const thrown = setup({
			reply: async () => {
				throw new Error("network down");
			},
		});
		await thrown.input("Fix the failing unit tests now");
		await vi.waitFor(() => expect(thrown.setName).toHaveBeenCalledWith("Fix the failing unit tests now"));
		expect(thrown.captured.usage).toEqual([]);
	});

	it("fails soft when the host session hooks throw", async () => {
		const { pi, captured } = createMockPi({
			getSessionName: vi.fn(() => undefined),
			setSessionName: vi.fn(() => {
				throw new Error("session locked");
			}),
		});
		autoname(pi);
		const ctx = createMockCtx({ sessionId: "s1" }) as never as Record<string, unknown> & {
			sessionManager: { getSessionId(): string };
		};
		for (const handler of captured.events.get("input") ?? []) {
			await handler({ type: "input", text: "fix the parser task", source: "interactive" }, ctx as never);
		}
		await vi.waitFor(() => expect(pi.setSessionName).toHaveBeenCalledWith("fix the parser task"));

		const throwingName = createMockPi({
			getSessionName: vi.fn(() => {
				throw new Error("no name");
			}),
		});
		autoname(throwingName.pi);
		for (const handler of throwingName.captured.events.get("input") ?? []) {
			await handler({ type: "input", text: "fix the parser task", source: "interactive" }, ctx as never);
		}
		await tick();
		expect(throwingName.captured.usage).toEqual([]);

		const throwingSession = createMockPi({
			getSessionName: vi.fn(() => undefined),
		});
		autoname(throwingSession.pi);
		const badCtx = createMockCtx() as never as Record<string, unknown> & {
			sessionManager: { getSessionId(): string };
		};
		badCtx.sessionManager = {
			getSessionId() {
				throw new Error("no session");
			},
		};
		for (const handler of throwingSession.captured.events.get("input") ?? []) {
			await handler({ type: "input", text: "fix the parser task", source: "interactive" }, badCtx as never);
		}
		await tick();
		expect(throwingSession.captured.usage).toEqual([]);
	});
});
