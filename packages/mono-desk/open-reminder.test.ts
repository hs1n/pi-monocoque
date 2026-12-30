import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDesk } from "@hs1n/mono-desk-store";
import { STATE_NOTE_MESSAGE_TYPE } from "@hs1n/mono-turn-kit";
import { createMockCtx, createMockPi } from "@hs1n/rpiv-test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import extension from "./index.js";
import { DATA_NOTE, formatOpenReminder, OPEN_REMINDER_LIMIT } from "./render.js";
import { TOOL_NAME } from "./schema.js";
import { __resetDesk } from "./watcher.js";

let dir: string;
let path: string;

function setup(sessionId: string, hasUI = true) {
	const { pi, captured } = createMockPi();
	extension(pi);
	const ctx = createMockCtx({ sessionId, hasUI });
	(ctx.ui as { setTitle?: unknown }).setTitle = vi.fn();
	const fire = async (event: string, payload: Record<string, unknown> = {}) => {
		const out: unknown[] = [];
		for (const h of captured.events.get(event) ?? []) out.push(await h(payload, ctx));
		return out.filter((r) => r !== undefined) as Array<{ message: { customType: string; content: string } }>;
	};
	const tool = captured.tools.get(TOOL_NAME);
	if (!tool?.execute) throw new Error("not registered");
	const ask = (question: string) =>
		tool.execute("t", { action: "ask", question } as never, undefined as never, undefined as never, ctx as never);
	return { fire, ask };
}

async function withDesk<T>(fn: (desk: Awaited<ReturnType<typeof openDesk>>) => T): Promise<T> {
	const desk = await openDesk({ path });
	try {
		return fn(desk);
	} finally {
		desk.close();
	}
}

beforeEach(async () => {
	dir = mkdtempSync(join(tmpdir(), "mono-desk-reminder-"));
	path = join(dir, "desk.db");
	await __resetDesk(path);
	vi.stubEnv("PI_DESK_ROLE", "");
	vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
});

afterEach(async () => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
	await __resetDesk();
	rmSync(dir, { recursive: true, force: true });
});

describe("open-decision reminder", () => {
	it("is not sent before any compaction", async () => {
		const { fire, ask } = setup("s1");
		await fire("session_start");
		await ask("Which DB?");
		expect(await fire("before_agent_start")).toEqual([]);
	});

	it("is sent once after a compaction, hidden", async () => {
		const { fire, ask } = setup("s1");
		await fire("session_start");
		await ask("Which DB?");
		await fire("session_compact");
		const [result] = await fire("before_agent_start");
		expect(result.message).toMatchObject({
			customType: STATE_NOTE_MESSAGE_TYPE,
			display: false,
			details: { sections: ["desk"] },
		});
		expect(result.message.content).toContain("Which DB?");
		expect(await fire("before_agent_start")).toEqual([]);
	});

	it("is sent after a tree jump, also without a UI", async () => {
		const { fire, ask } = setup("s1", false);
		await fire("session_start");
		await ask("Ship it?");
		await fire("session_tree");
		const [result] = await fire("before_agent_start");
		expect(result.message.content).toContain("Ship it?");
	});

	it("lists only this session's open decisions", async () => {
		const { fire, ask } = setup("s1");
		await fire("session_start");
		await ask("Mine, still open?");
		await ask("Mine, answered?");
		await withDesk((desk) => {
			desk.addDecision({ question: "Theirs?", source: "pi:s2" });
			const answered = desk.listDecisions().find((d) => d.question === "Mine, answered?");
			if (!answered) throw new Error("missing");
			desk.answerDecision(answered.id, "SECRET ANSWER", "user");
		});
		await fire("session_compact");
		const [result] = await fire("before_agent_start");
		expect(result.message.content).toContain("Mine, still open?");
		expect(result.message.content).not.toContain("Theirs?");
		expect(result.message.content).not.toContain("Mine, answered?");
		expect(result.message.content).not.toContain("SECRET ANSWER");
	});

	it("leaves out a decision that a goal holds", async () => {
		const { fire, ask } = setup("s1");
		await fire("session_start");
		await ask("Plain one?");
		await withDesk((desk) => {
			const goal = desk.createGoal({
				workstream: "ws",
				title: "t",
				criteria: [{ id: "c1", text: "x", kind: "judgment" }],
				ownerSession: "s1",
				maxTurns: 1,
			});
			desk.openGoalDecision(goal.id, "s1", { question: "Goal stopped: t", source: "pi:s1" });
		});
		await fire("session_compact");
		const [result] = await fire("before_agent_start");
		expect(result.message.content).toContain("Plain one?");
		expect(result.message.content).not.toContain("Goal stopped");
	});

	it("sends nothing when no decision of this session is open", async () => {
		const { fire } = setup("s1");
		await fire("session_start");
		await withDesk((desk) => desk.addDecision({ question: "Theirs?", source: "pi:s2" }));
		await fire("session_compact");
		expect(await fire("before_agent_start")).toEqual([]);
	});
});

describe("formatOpenReminder", () => {
	it("is undefined with no open decision", () => {
		expect(formatOpenReminder([])).toBeUndefined();
	});

	it("caps the list and counts the rest", async () => {
		const open = await withDesk((desk) => {
			for (let i = 1; i <= OPEN_REMINDER_LIMIT + 2; i++) desk.addDecision({ question: `Q${i}?`, source: "pi:s1" });
			return desk.listDecisions();
		});
		const text = formatOpenReminder(open) ?? "";
		expect(text.split("\n").filter((l) => l.startsWith("- #"))).toHaveLength(OPEN_REMINDER_LIMIT);
		expect(text).toContain("+2 more");
		expect(text).toContain(`${OPEN_REMINDER_LIMIT + 2} desk decisions`);
		expect(text.endsWith(DATA_NOTE)).toBe(true);
	});
});
