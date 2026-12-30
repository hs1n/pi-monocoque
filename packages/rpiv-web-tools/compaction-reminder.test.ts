import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { STATE_NOTE_MESSAGE_TYPE } from "@hs1n/mono-turn-kit";
import { createMockCtx, createMockPi } from "@hs1n/rpiv-test-utils";
import { describe, expect, it } from "vitest";
import { COMPACTION_REMINDER_TEXT, COMPACTION_REMINDER_TYPE, needsCompactionReminder } from "./compaction-reminder.js";
import registerWebTools from "./index.js";

let n = 0;
const base = () => ({ id: `e${++n}`, parentId: null, timestamp: "2026-12-30T00:00:00.000Z" });
const user = (): SessionEntry =>
	({ ...base(), type: "message", message: { role: "user", content: "hi", timestamp: 0 } }) as SessionEntry;
const result = (toolName: string): SessionEntry =>
	({
		...base(),
		type: "message",
		message: { role: "toolResult", toolCallId: "c", toolName, content: [], isError: false, timestamp: 0 },
	}) as SessionEntry;
const compaction = (firstKeptEntryId: string): SessionEntry =>
	({ ...base(), type: "compaction", summary: "s", firstKeptEntryId, tokensBefore: 1 }) as SessionEntry;
const reminder = (): SessionEntry =>
	({
		...base(),
		type: "custom_message",
		customType: COMPACTION_REMINDER_TYPE,
		content: COMPACTION_REMINDER_TEXT,
		display: false,
	}) as SessionEntry;

const note = (sections: string[]): SessionEntry =>
	({
		...base(),
		type: "custom_message",
		customType: STATE_NOTE_MESSAGE_TYPE,
		content: "note",
		display: false,
		details: { sections },
	}) as SessionEntry;

function setup(branch: SessionEntry[]) {
	const { pi, captured } = createMockPi();
	registerWebTools(pi);
	const ctx = createMockCtx({ branch });
	const fire = async (event: string) => {
		const out: unknown[] = [];
		for (const h of captured.events.get(event) ?? []) out.push(await h({}, ctx));
		return out.filter((r) => r !== undefined);
	};
	return { fire };
}

describe("needsCompactionReminder", () => {
	it("is false with no compaction", () => {
		expect(needsCompactionReminder([user(), result("web_fetch")])).toBe(false);
	});

	it("is false when no web result was summarized", () => {
		const kept = user();
		expect(needsCompactionReminder([user(), result("bash"), kept, compaction(kept.id)])).toBe(false);
	});

	it("is false when the web result is only in the kept span", () => {
		const kept = user();
		expect(needsCompactionReminder([user(), kept, result("web_search"), compaction(kept.id)])).toBe(false);
	});

	it("is true when a web result was summarized", () => {
		const kept = user();
		expect(needsCompactionReminder([result("web_search"), kept, compaction(kept.id)])).toBe(true);
	});

	it("is true again for a second compaction when the web use was before the first", () => {
		const kept1 = user();
		const kept2 = user();
		const branch = [result("web_fetch"), kept1, compaction(kept1.id), reminder(), kept2, compaction(kept2.id)];
		expect(needsCompactionReminder(branch)).toBe(true);
	});

	it("is false when a reminder follows the latest compaction", () => {
		const kept = user();
		expect(needsCompactionReminder([result("web_fetch"), kept, compaction(kept.id), reminder()])).toBe(false);
	});

	it("is false when a state note with the web section follows the latest compaction", () => {
		const kept = user();
		expect(needsCompactionReminder([result("web_fetch"), kept, compaction(kept.id), note(["goal", "web"])])).toBe(
			false,
		);
	});

	it("is still true when a state note with no web section follows the latest compaction", () => {
		const kept = user();
		expect(needsCompactionReminder([result("web_fetch"), kept, compaction(kept.id), note(["goal"])])).toBe(true);
	});
});

describe("compaction reminder hook", () => {
	it("sends one hidden message after a compaction that summarized web output", async () => {
		const kept = user();
		const { fire } = setup([result("web_fetch"), kept, compaction(kept.id)]);
		await fire("session_start");
		await fire("session_compact");
		const out = (await fire("before_agent_start")) as Array<{
			message: { customType: string; content: string; display: boolean; details: unknown };
		}>;
		expect(out).toHaveLength(1);
		expect(out[0].message).toMatchObject({
			customType: STATE_NOTE_MESSAGE_TYPE,
			display: false,
			details: { sections: ["web"] },
		});
		expect(out[0].message.content).toContain(COMPACTION_REMINDER_TEXT);
		expect(await fire("before_agent_start")).toEqual([]);
	});

	it("sends after a resume of a session whose old compaction summarized web output", async () => {
		const kept = user();
		const { fire } = setup([result("web_search"), kept, compaction(kept.id), user()]);
		await fire("session_start");
		expect(await fire("before_agent_start")).toHaveLength(1);
		expect(await fire("before_agent_start")).toEqual([]);
	});

	it("sends again after the next compaction", async () => {
		const kept = user();
		const { fire } = setup([result("web_search"), kept, compaction(kept.id)]);
		expect(await fire("before_agent_start")).toHaveLength(1);
		await fire("session_compact");
		expect(await fire("before_agent_start")).toHaveLength(1);
	});

	it("sends nothing in a session with no web use", async () => {
		const kept = user();
		const { fire } = setup([user(), result("bash"), kept, compaction(kept.id)]);
		await fire("session_compact");
		expect(await fire("before_agent_start")).toEqual([]);
	});

	it("keeps the text to three short sentences", () => {
		const sentences = COMPACTION_REMINDER_TEXT.split(/(?<=\.)\s+/);
		expect(sentences).toHaveLength(3);
		for (const s of sentences) expect(s.split(/\s+/).length).toBeLessThanOrEqual(20);
	});
});
