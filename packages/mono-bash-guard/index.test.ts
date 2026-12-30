import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type {
	BeforeAgentStartEvent,
	ExtensionContext,
	SessionEntry,
	ToolCallEvent,
	UserBashEvent,
} from "@earendil-works/pi-coding-agent";
import { SETTLE_DELAY_MS, turnScheduler } from "@hs1n/mono-turn-kit";
import { configPath } from "@hs1n/rpiv-config";
import { createMockPi } from "@hs1n/rpiv-test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CONFIG, loadBashGuardConfig } from "./config.js";
import register, {
	commandKey,
	guardGuideline,
	RESUME_MAX_WAIT_MS,
	RESUME_MESSAGE_TYPE,
	RESUME_POLL_MS,
	RESUME_REQUEST_KEY,
} from "./index.js";

type Handler = (
	event: ToolCallEvent,
	ctx: ExtensionContext,
) => Promise<{ block?: boolean; reason?: string } | undefined>;
type BeforeHandler = (event: BeforeAgentStartEvent) => Promise<void>;
type UserBashHandler = (event: UserBashEvent, ctx: ExtensionContext) => Promise<undefined>;

const CONFIG = configPath("mono-bash-guard", "config.json");

function writeConfig(data: unknown): void {
	mkdirSync(dirname(CONFIG), { recursive: true });
	writeFileSync(CONFIG, JSON.stringify(data));
}

let base: string;
let root: string;

beforeEach(() => {
	base = realpathSync(mkdtempSync(join(tmpdir(), "bash-guard-")));
	root = join(base, "project");
	mkdirSync(join(root, ".git"), { recursive: true });
	mkdirSync(join(root, "src"), { recursive: true });
	writeConfig({});
});

afterEach(() => {
	rmSync(base, { recursive: true, force: true });
});

const ctx = (cwd = root) => ({ cwd }) as unknown as ExtensionContext;

function toolCall(toolName: string, input: Record<string, unknown>): ToolCallEvent {
	return { toolName, toolCallId: "call-1", input } as unknown as ToolCallEvent;
}

function registerHooks() {
	const { pi, captured } = createMockPi();
	register(pi);
	const toolCallHandlers = captured.events.get("tool_call") ?? [];
	const beforeHandlers = captured.events.get("before_agent_start") ?? [];
	expect(toolCallHandlers).toHaveLength(1);
	expect(beforeHandlers).toHaveLength(1);
	return {
		before: beforeHandlers[0] as unknown as BeforeHandler,
		toolCall: toolCallHandlers[0] as unknown as Handler,
	};
}

function handler(): Handler {
	return registerHooks().toolCall;
}

function beforeEvent(guidelines: string[] = []): BeforeAgentStartEvent {
	return { systemPromptOptions: { promptGuidelines: guidelines } } as unknown as BeforeAgentStartEvent;
}

describe("loadBashGuardConfig", () => {
	it("returns the defaults without a config file", () => {
		rmSync(CONFIG);
		expect(loadBashGuardConfig()).toEqual(DEFAULT_CONFIG);
		expect(DEFAULT_CONFIG.protectedBranches).toEqual(["main", "master"]);
	});

	it("reads protectedBranches, and falls back for a list with a bad entry", () => {
		writeConfig({ protectedBranches: [" develop ", "release/*"] });
		expect(loadBashGuardConfig().protectedBranches).toEqual(["develop", "release/*"]);
		writeConfig({ protectedBranches: [] });
		expect(loadBashGuardConfig().protectedBranches).toEqual([]);
		for (const bad of ["main", ["develop", 1], ["develop", ""]]) {
			writeConfig({ protectedBranches: bad });
			expect(loadBashGuardConfig().protectedBranches).toEqual(["main", "master"]);
		}
	});

	it("gives the strict value and warns once for a file that does not parse", () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			for (const contents of ['{ "allowBranchPush": true, "protectedBranches": ["dev"], }', "[]"]) {
				writeFileSync(CONFIG, contents);
				warn.mockClear();
				expect(loadBashGuardConfig()).toEqual({
					enabled: true,
					allowBranchPush: false,
					protectedBranches: ["main", "master"],
					autoContinue: true,
				});
				loadBashGuardConfig();
				expect(warn).toHaveBeenCalledTimes(1);
				expect(warn.mock.calls[0]?.[0]).toContain(CONFIG);
				expect(warn.mock.calls[0]?.[0]).toContain("git push is blocked until you fix it");
			}
		} finally {
			warn.mockRestore();
		}
	});

	it("reads booleans, and falls back for another value", () => {
		writeConfig({ enabled: false, allowBranchPush: false, autoContinue: false });
		expect(loadBashGuardConfig()).toMatchObject({ enabled: false, allowBranchPush: false, autoContinue: false });
		writeConfig({ enabled: "false", allowBranchPush: 0, autoContinue: null });
		expect(loadBashGuardConfig()).toEqual(DEFAULT_CONFIG);
	});

	it("reads protectedBranches, and falls back for a list with a bad entry", () => {
		writeConfig({ protectedBranches: [" develop ", "release/*"] });
		expect(loadBashGuardConfig().protectedBranches).toEqual(["develop", "release/*"]);
		writeConfig({ protectedBranches: [] });
		expect(loadBashGuardConfig().protectedBranches).toEqual([]);
		for (const bad of ["main", ["develop", 1], ["develop", ""]]) {
			writeConfig({ protectedBranches: bad });
			expect(loadBashGuardConfig().protectedBranches).toEqual(["main", "master"]);
		}
	});
});

describe("before_agent_start hook", () => {
	it("adds the rules guideline and does not duplicate it", async () => {
		const event = beforeEvent(["Existing rule."]);
		const { before } = registerHooks();
		await before(event);
		await before(event);
		expect(event.systemPromptOptions.promptGuidelines).toEqual(["Existing rule.", guardGuideline(DEFAULT_CONFIG)]);
	});

	it("names the configured protected branches, or every push when branch push is off", async () => {
		writeConfig({ protectedBranches: ["develop", "release/*"] });
		const event = beforeEvent();
		await registerHooks().before(event);
		const [guideline] = event.systemPromptOptions.promptGuidelines;
		expect(guideline).toContain("`develop`, `release/*`, the remote's default branch");
		expect(guardGuideline({ allowBranchPush: false, protectedBranches: [] })).toContain(
			"blocks `git push`, privilege",
		);
	});

	it("adds no guideline when the guard is disabled", async () => {
		writeConfig({ enabled: false });
		const event = beforeEvent();
		await registerHooks().before(event);
		expect(event.systemPromptOptions.promptGuidelines).toEqual([]);
	});
});

describe("tool_call hook", () => {
	it("blocks git push and names the config switch", async () => {
		const result = await handler()(toolCall("bash", { command: "git push origin main" }), ctx());
		expect(result).toMatchObject({ block: true });
		expect(result?.reason).toContain("The bash guard blocked this call");
		expect(result?.reason).toContain("git push");
		expect(result?.reason).toContain("enabled");
	});

	it("says the config file does not parse, warns once, and reads no config for unguarded tools", async () => {
		writeFileSync(CONFIG, '{ "enabled": false, }');
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			for (let i = 0; i < 5; i++) await handler()(toolCall("read", { path: "a" }), ctx());
			expect(warn).not.toHaveBeenCalled();
			const result = await handler()(toolCall("bash", { command: "git push origin main" }), ctx());
			await handler()(toolCall("bash", { command: "git push origin main" }), ctx());
			expect(result?.reason).toContain(`The config file at ${CONFIG} is not valid JSON`);
			expect(warn).toHaveBeenCalledTimes(1);
		} finally {
			warn.mockRestore();
		}
	});

	it("blocks a push of any branch while the config file does not parse", async () => {
		writeFileSync(CONFIG, '{ "allowBranchPush": true, }');
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			const result = await handler()(toolCall("bash", { command: "git push -u origin feat/x" }), ctx());
			expect(result).toMatchObject({ block: true });
			expect(result?.reason).toContain("git push is blocked until you fix it");
		} finally {
			warn.mockRestore();
		}
	});

	it("allows a push of a branch other than main, and blocks it when allowBranchPush is off", async () => {
		const call = toolCall("bash", { command: "git push -u origin feat/x" });
		await expect(handler()(call, ctx())).resolves.toBeUndefined();
		writeConfig({ allowBranchPush: false });
		const result = await handler()(call, ctx());
		expect(result).toMatchObject({ block: true });
		expect(result?.reason).toContain("git push");
	});

	it("passes the configured protected branches to the rules", async () => {
		writeConfig({ protectedBranches: ["develop"] });
		await expect(handler()(toolCall("bash", { command: "git push origin develop" }), ctx())).resolves.toMatchObject({
			block: true,
		});
		await expect(handler()(toolCall("bash", { command: "git push origin main" }), ctx())).resolves.toBeUndefined();
	});

	it("tells the model the user can run a blocked bash command with !", async () => {
		const result = await handler()(toolCall("bash", { command: "git push origin main" }), ctx());
		expect(result?.reason).toContain("with `!`");
		const write = await handler()(toolCall("write", { path: ".git/config", content: "x" }), ctx());
		expect(write?.reason).not.toContain("with `!`");
	});

	it("blocks a command the guard cannot parse (fail closed)", async () => {
		const result = await handler()(toolCall("bash", { command: "echo 'unclosed" }), ctx());
		expect(result).toMatchObject({ block: true });
		expect(result?.reason).toContain("cannot parse");
	});

	it("blocks rm outside the project root", async () => {
		const result = await handler()(toolCall("bash", { command: "rm -rf /etc/hosts" }), ctx());
		expect(result).toMatchObject({ block: true });
	});

	it("allows a safe command", async () => {
		await expect(handler()(toolCall("bash", { command: "git status && npm test" }), ctx())).resolves.toBeUndefined();
	});

	it("blocks an edit or write path outside the project root", async () => {
		const outside = join(base, "outside.ts");
		await expect(handler()(toolCall("edit", { path: outside, edits: [] }), ctx())).resolves.toMatchObject({
			block: true,
		});
		await expect(handler()(toolCall("write", { path: "../outside.ts", content: "x" }), ctx())).resolves.toMatchObject(
			{
				block: true,
			},
		);
	});

	it("blocks a write into .git/", async () => {
		await expect(handler()(toolCall("write", { path: ".git/config", content: "x" }), ctx())).resolves.toMatchObject({
			block: true,
		});
	});

	it("allows an edit or write inside the project root", async () => {
		await expect(handler()(toolCall("edit", { path: "src/a.ts", edits: [] }), ctx())).resolves.toBeUndefined();
		await expect(handler()(toolCall("write", { path: "src/b.ts", content: "x" }), ctx())).resolves.toBeUndefined();
	});

	it("ignores other tools", async () => {
		await expect(handler()(toolCall("read", { path: "/etc/hosts" }), ctx())).resolves.toBeUndefined();
	});

	it("allows everything when the guard is disabled", async () => {
		writeConfig({ enabled: false });
		await expect(handler()(toolCall("bash", { command: "git push" }), ctx())).resolves.toBeUndefined();
		await expect(handler()(toolCall("write", { path: "/tmp/x", content: "x" }), ctx())).resolves.toBeUndefined();
	});
});

describe("commandKey", () => {
	it("trims and collapses whitespace", () => {
		expect(commandKey("  git  push\torigin   main \n")).toBe("git push origin main");
	});
});

describe("user_bash resume", () => {
	const BLOCKED = "git push origin main";

	/** A fake session: `append` moves the leaf the way Pi does when it records a `!` command. */
	function fakeSession() {
		let leaf: SessionEntry | undefined;
		let idle = true;
		let n = 0;
		const ctxValue = {
			cwd: root,
			isIdle: () => idle,
			hasPendingMessages: () => false,
			sessionManager: {
				getSessionId: () => "bash-guard-session",
				getLeafId: () => leaf?.id ?? null,
				getLeafEntry: () => leaf,
			},
		} as unknown as ExtensionContext;
		return {
			ctx: ctxValue,
			setIdle(value: boolean) {
				idle = value;
			},
			appendBash(command: string, exitCode: number | undefined = 0) {
				n++;
				leaf = {
					type: "message",
					id: `e${n}`,
					message: { role: "bashExecution", command, output: "", exitCode, cancelled: false, truncated: false },
				} as unknown as SessionEntry;
			},
			appendUser() {
				n++;
				leaf = {
					type: "message",
					id: `e${n}`,
					message: { role: "user", content: "hi" },
				} as unknown as SessionEntry;
			},
		};
	}

	function setup() {
		const { pi, captured } = createMockPi();
		register(pi);
		const find = (name: string) => captured.events.get(name)?.[0];
		return {
			pi,
			sendMessage: pi.sendMessage as unknown as ReturnType<typeof vi.fn>,
			toolCall: find("tool_call") as Handler,
			beforeAgentStart: find("before_agent_start") as (event: unknown) => Promise<void>,
			userBash: find("user_bash") as UserBashHandler,
			sessionStart: find("session_start") as () => Promise<void>,
		};
	}

	const bashEvent = (command: string, excludeFromContext = false) =>
		({ type: "user_bash", command, excludeFromContext, cwd: root }) as UserBashEvent;

	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("resumes the agent once the user's run of a blocked command is recorded", async () => {
		const hooks = setup();
		const session = fakeSession();
		await hooks.toolCall(toolCall("bash", { command: BLOCKED }), session.ctx);
		await expect(hooks.userBash(bashEvent(` ${BLOCKED} `), session.ctx)).resolves.toBeUndefined();

		vi.advanceTimersByTime(RESUME_POLL_MS * 3);
		expect(hooks.sendMessage).not.toHaveBeenCalled();

		session.appendBash(` ${BLOCKED} `, 1);
		vi.advanceTimersByTime(RESUME_POLL_MS + SETTLE_DELAY_MS);
		expect(hooks.sendMessage).toHaveBeenCalledTimes(1);
		const [message, options] = hooks.sendMessage.mock.calls[0] as [
			{ customType: string; content: string; details: unknown },
			unknown,
		];
		expect(message.customType).toBe(RESUME_MESSAGE_TYPE);
		expect(message.content).toContain("exited with code 1");
		expect(options).toEqual({ triggerTurn: true });

		vi.advanceTimersByTime(RESUME_POLL_MS * 5);
		expect(hooks.sendMessage).toHaveBeenCalledTimes(1);
	});

	it("resumes only once per block", async () => {
		const hooks = setup();
		const session = fakeSession();
		await hooks.toolCall(toolCall("bash", { command: BLOCKED }), session.ctx);
		await hooks.userBash(bashEvent(BLOCKED), session.ctx);
		session.appendBash(BLOCKED);
		vi.advanceTimersByTime(RESUME_POLL_MS);
		await hooks.userBash(bashEvent(BLOCKED), session.ctx);
		session.appendBash(BLOCKED);
		vi.advanceTimersByTime(RESUME_POLL_MS * 2 + SETTLE_DELAY_MS);
		expect(hooks.sendMessage).toHaveBeenCalledTimes(1);
	});

	it.each([
		["a command the guard did not block", "git status", false],
		["a !! command", BLOCKED, true],
	])("does not resume for %s", async (_label, command, exclude) => {
		const hooks = setup();
		const session = fakeSession();
		await hooks.toolCall(toolCall("bash", { command: BLOCKED }), session.ctx);
		await hooks.userBash(bashEvent(command, exclude), session.ctx);
		session.appendBash(command);
		vi.advanceTimersByTime(RESUME_POLL_MS * 2 + SETTLE_DELAY_MS);
		expect(hooks.sendMessage).not.toHaveBeenCalled();
	});

	it("does not resume when autoContinue is off, or while the agent runs", async () => {
		writeConfig({ autoContinue: false });
		const hooks = setup();
		const session = fakeSession();
		await hooks.toolCall(toolCall("bash", { command: BLOCKED }), session.ctx);
		await hooks.userBash(bashEvent(BLOCKED), session.ctx);
		writeConfig({});
		await hooks.toolCall(toolCall("bash", { command: BLOCKED }), session.ctx);
		session.setIdle(false);
		await hooks.userBash(bashEvent(BLOCKED), session.ctx);
		session.appendBash(BLOCKED);
		vi.advanceTimersByTime(RESUME_POLL_MS * 2 + SETTLE_DELAY_MS);
		expect(hooks.sendMessage).not.toHaveBeenCalled();
	});

	it("stops waiting when another entry lands first, when the session restarts, or after the max wait", async () => {
		const hooks = setup();
		const session = fakeSession();
		await hooks.toolCall(toolCall("bash", { command: BLOCKED }), session.ctx);
		await hooks.userBash(bashEvent(BLOCKED), session.ctx);
		session.appendUser();
		vi.advanceTimersByTime(RESUME_POLL_MS);
		session.appendBash(BLOCKED);
		vi.advanceTimersByTime(RESUME_POLL_MS * 2);

		await hooks.toolCall(toolCall("bash", { command: BLOCKED }), session.ctx);
		await hooks.userBash(bashEvent(BLOCKED), session.ctx);
		await hooks.sessionStart();
		session.appendBash(BLOCKED);
		vi.advanceTimersByTime(RESUME_POLL_MS * 2);

		await hooks.toolCall(toolCall("bash", { command: BLOCKED }), session.ctx);
		await hooks.userBash(bashEvent(BLOCKED), session.ctx);
		vi.advanceTimersByTime(RESUME_MAX_WAIT_MS + RESUME_POLL_MS * 2);
		session.appendBash(BLOCKED);
		vi.advanceTimersByTime(RESUME_POLL_MS * 2 + SETTLE_DELAY_MS);
		expect(hooks.sendMessage).not.toHaveBeenCalled();
	});

	it("asks the turn scheduler for the resume, with the bash-guard source", async () => {
		const hooks = setup();
		const session = fakeSession();
		await hooks.toolCall(toolCall("bash", { command: BLOCKED }), session.ctx);
		await hooks.userBash(bashEvent(BLOCKED), session.ctx);
		session.appendBash(BLOCKED, 0);
		vi.advanceTimersByTime(RESUME_POLL_MS);

		const pending = turnScheduler(hooks.pi, session.ctx).pending();
		expect(pending).toHaveLength(1);
		expect(pending[0]).toMatchObject({
			source: "bash-guard",
			key: RESUME_REQUEST_KEY,
			message: { customType: RESUME_MESSAGE_TYPE, display: true, details: { command: BLOCKED, exitCode: 0 } },
		});
		expect(pending[0].deliverAs).toBeUndefined();
		expect(hooks.sendMessage).not.toHaveBeenCalled();

		vi.advanceTimersByTime(SETTLE_DELAY_MS);
		expect(hooks.sendMessage).toHaveBeenCalledTimes(1);
		expect(hooks.sendMessage.mock.calls[0][1]).toEqual({ triggerTurn: true });
		expect(turnScheduler(hooks.pi, session.ctx).pending()).toHaveLength(0);
	});

	it("keeps the resume of one wait when another wait ends with no resume", async () => {
		const hooks = setup();
		const session = fakeSession();
		const other = "git push origin dev";
		await hooks.toolCall(toolCall("bash", { command: BLOCKED }), session.ctx);
		await hooks.toolCall(toolCall("bash", { command: other }), session.ctx);
		await hooks.userBash(bashEvent(BLOCKED), session.ctx);
		await hooks.userBash(bashEvent(other), session.ctx);
		session.appendBash(BLOCKED);
		vi.advanceTimersByTime(RESUME_POLL_MS + SETTLE_DELAY_MS);
		expect(hooks.sendMessage).toHaveBeenCalledTimes(1);
		expect(hooks.sendMessage.mock.calls[0][0]).toMatchObject({ details: { command: BLOCKED } });
	});

	it("drops a waiting resume when a user prompt starts a run first, or the session restarts", async () => {
		const hooks = setup();
		const session = fakeSession();
		const scheduler = turnScheduler(hooks.pi, session.ctx);
		const resumeOnce = async (): Promise<void> => {
			await hooks.toolCall(toolCall("bash", { command: BLOCKED }), session.ctx);
			await hooks.userBash(bashEvent(BLOCKED), session.ctx);
			session.appendBash(BLOCKED);
			vi.advanceTimersByTime(RESUME_POLL_MS);
			expect(scheduler.pending()).toHaveLength(1);
		};

		await resumeOnce();
		await hooks.beforeAgentStart({ messageType: "custom", systemPromptOptions: { promptGuidelines: [] } });
		expect(scheduler.pending()).toHaveLength(1);
		await hooks.beforeAgentStart({ messageType: "user", systemPromptOptions: { promptGuidelines: [] } });
		expect(scheduler.pending()).toHaveLength(0);

		await resumeOnce();
		await hooks.sessionStart();
		expect(scheduler.pending()).toHaveLength(0);

		vi.advanceTimersByTime(SETTLE_DELAY_MS * 2);
		expect(hooks.sendMessage).not.toHaveBeenCalled();
	});
});
