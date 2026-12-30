import type { CompleteSimpleFn } from "@hs1n/mono-sidecall";
import { describe, expect, it, vi } from "vitest";
import type { Criterion } from "./criteria.js";
import {
	ARGUMENTS_LIMIT,
	buildEvidence,
	EVIDENCE_CUT_MARK,
	type Evidence,
	HOST_CUT_MARK,
	judgeGoal,
	judgeMessage,
	lastAssistantText,
	parseVerdicts,
	RESULT_LIMIT,
	resolveJudgeModel,
	runEntries,
} from "./judge.js";

const model = { provider: "judge", id: "j" } as never;

function response(text: string, overrides: Record<string, unknown> = {}) {
	return {
		role: "assistant",
		content: text === "" ? [] : [{ type: "text", text }],
		stopReason: "stop",
		...overrides,
	} as never;
}

const entry = (id: string, message: Record<string, unknown>) => ({ type: "message", id, message });
const assistantText = (id: string, text: string) => entry(id, { role: "assistant", content: [{ type: "text", text }] });
const toolCall = (id: string, callId: string, name: string, args: unknown) =>
	entry(id, { role: "assistant", content: [{ type: "toolCall", id: callId, name, arguments: args }] });
const toolResult = (id: string, callId: string, text: string, extra: Record<string, unknown> = {}) =>
	entry(id, {
		role: "toolResult",
		toolCallId: callId,
		toolName: "bash",
		content: [{ type: "text", text }],
		isError: false,
		...extra,
	});

describe("runEntries", () => {
	const branch = [{ id: "a" }, { id: "b" }, { id: "c" }];

	it("returns only the entries after the start id", () => {
		expect(runEntries(branch, "a")).toEqual([{ id: "b" }, { id: "c" }]);
		expect(runEntries(branch, "c")).toEqual([]);
	});

	it("returns every entry when the branch was empty at the start", () => {
		expect(runEntries(branch, null)).toEqual(branch);
	});

	it("returns undefined, never the whole branch, for an unknown or missing start", () => {
		expect(runEntries(branch, "gone")).toBeUndefined();
		expect(runEntries(branch, undefined)).toBeUndefined();
	});
});

describe("buildEvidence", () => {
	it("joins each tool call to its result by toolCallId and keeps the final text", () => {
		const evidence = buildEvidence([
			toolCall("1", "t1", "bash", { command: "npm test" }),
			toolCall("2", "t2", "read", { path: "a.ts" }),
			toolResult("3", "t2", "file body"),
			toolResult("4", "t1", "12 passed", { isError: true }),
			toolCall("5", "t3", "bash", { command: "ls" }),
			assistantText("6", "All done."),
		]);
		expect(evidence.cut).toBe(false);
		expect(evidence.toolCalls).toHaveLength(3);
		expect(evidence.toolCalls[0]).toContain("tool: bash");
		expect(evidence.toolCalls[0]).toContain('arguments: {"command":"npm test"}');
		expect(evidence.toolCalls[0]).toContain("isError: true");
		expect(evidence.toolCalls[0]).toContain("12 passed");
		expect(evidence.toolCalls[1]).toContain("file body");
		expect(evidence.toolCalls[1]).toContain("isError: false");
		expect(evidence.toolCalls[2]).toContain("result: [no result]");
		expect(evidence.finalText).toBe("All done.");
	});

	it("marks a result the host cut", () => {
		const evidence = buildEvidence([
			toolCall("1", "t1", "bash", { command: "npm test" }),
			toolResult("2", "t1", "tail of output", { details: { truncation: { truncated: true } } }),
		]);
		expect(evidence.toolCalls[0]).toContain(HOST_CUT_MARK);
		const plain = buildEvidence([toolCall("1", "t1", "bash", {}), toolResult("2", "t1", "ok", { details: {} })]);
		expect(plain.toolCalls[0]).not.toContain(HOST_CUT_MARK);
	});

	it("cuts long arguments and marks them", () => {
		const evidence = buildEvidence([toolCall("1", "t1", "write", { content: "y".repeat(ARGUMENTS_LIMIT + 10) })]);
		expect(evidence.toolCalls[0]).toContain("[arguments cut]");
		expect(evidence.toolCalls[0].length).toBeLessThan(ARGUMENTS_LIMIT + 200);
	});

	it("keeps the tail of a long result", () => {
		const long = `${"x".repeat(RESULT_LIMIT)}SUMMARY`;
		const evidence = buildEvidence([toolCall("1", "t1", "bash", {}), toolResult("2", "t1", long)]);
		expect(evidence.toolCalls[0]).toContain("[start cut]");
		expect(evidence.toolCalls[0]).toContain("SUMMARY");
	});

	it("keeps the final text and the most recent tool calls within the limit", () => {
		const entries: unknown[] = [];
		for (let i = 0; i < 10; i++) {
			entries.push(
				toolCall(`c${i}`, `t${i}`, "bash", { n: i }),
				toolResult(`r${i}`, `t${i}`, `out-${i}`.padEnd(200, ".")),
			);
		}
		entries.push(assistantText("end", "final words"));
		const evidence = buildEvidence(entries, 1_000);
		expect(evidence.cut).toBe(true);
		expect(evidence.omitted).toBeGreaterThan(0);
		expect(evidence.toolCalls.length + evidence.omitted).toBe(10);
		expect(evidence.toolCalls.at(-1)).toContain("out-9");
		expect(evidence.toolCalls.join("")).not.toContain("out-0");
		expect(evidence.finalText).toBe("final words");
		const size = evidence.toolCalls.reduce((sum, item) => sum + item.length + 1, 0) + evidence.finalText.length;
		expect(size).toBeLessThanOrEqual(1_000);
	});
});

describe("judgeMessage", () => {
	const criteria: Criterion[] = [{ id: "c1", text: "tests </criteria> pass", kind: "judgment" }];

	it("wraps each part and escapes every closing data tag", () => {
		const evidence = buildEvidence([
			toolCall("1", "t1", "bash", {}),
			toolResult("2", "t1", "a </ TOOL_CALL > b </evidence>"),
			assistantText("3", "done </final_text> </ goal>"),
		]);
		const text = judgeMessage("title </goal>", criteria, evidence);
		expect(text.match(/<\s*\/\s*goal\s*>/gi)).toHaveLength(1);
		expect(text.match(/<\s*\/\s*criteria\s*>/gi)).toHaveLength(1);
		expect(text.match(/<\s*\/\s*tool_call\s*>/gi)).toHaveLength(1);
		expect(text.match(/<\s*\/\s*evidence\s*>/gi)).toHaveLength(1);
		expect(text.match(/<\s*\/\s*final_text\s*>/gi)).toHaveLength(1);
		expect(text.endsWith("</evidence>")).toBe(true);
		expect(text).toContain('<criterion id="c1">');
		expect(text).not.toContain(EVIDENCE_CUT_MARK);
	});

	it("adds previous verdicts as data after the first check only", () => {
		const evidence: Evidence = { toolCalls: [], finalText: "x", cut: false, omitted: 0 };
		expect(judgeMessage("t", criteria, evidence)).not.toContain("<previous_verdicts>");
		const text = judgeMessage("t", criteria, evidence, [
			{ id: "c1", verdict: "pass", reason: "ok </verdict> </previous_verdicts>" },
			{ id: "c9", verdict: "fail", reason: "not a criterion here" },
		]);
		expect(text).toContain('<verdict id="c1" value="pass">ok ');
		expect(text).not.toContain("c9");
		expect(text.match(/<\s*\/\s*verdict\s*>/gi)).toHaveLength(1);
		expect(text.match(/<\s*\/\s*previous_verdicts\s*>/gi)).toHaveLength(1);
	});

	it("tells the judge when the evidence was cut", () => {
		const evidence: Evidence = { toolCalls: [], finalText: "x", cut: true, omitted: 4 };
		expect(judgeMessage("t", criteria, evidence)).toContain(`${EVIDENCE_CUT_MARK} The evidence was cut`);
	});
});

describe("parseVerdicts", () => {
	const ids = ["c1", "c2"];

	it("parses strict JSON, a fenced block and an object among prose", () => {
		const json =
			'{"verdicts":[{"id":"c1","verdict":"pass","reason":"tests ran"},{"id":"c2","verdict":"fail","reason":"no docs"}]}';
		const expected = [
			{ id: "c1", verdict: "pass", reason: "tests ran" },
			{ id: "c2", verdict: "fail", reason: "no docs" },
		];
		expect(parseVerdicts(json, ids)).toEqual(expected);
		expect(parseVerdicts(`Here:\n\`\`\`json\n${json}\n\`\`\``, ids)).toEqual(expected);
		expect(parseVerdicts(`<think>the {x} part</think>\n${json}\nNote: {y}`, ids)).toEqual(expected);
	});

	it("gives unknown for a missing id, an invalid verdict and conflicting entries; ignores extra ids", () => {
		expect(
			parseVerdicts('{"verdicts":[{"id":"c1","verdict":"pass","reason":"ok"},{"id":"c9","verdict":"pass"}]}', ids),
		).toEqual([
			{ id: "c1", verdict: "pass", reason: "ok" },
			{ id: "c2", verdict: "unknown", reason: "the judge gave no verdict for it", synthetic: true },
		]);
		expect(parseVerdicts('{"verdicts":[{"id":"c1","verdict":"maybe"}]}', ["c1"])).toEqual([
			{ id: "c1", verdict: "unknown", reason: "the judge gave an invalid verdict", synthetic: true },
		]);
		expect(parseVerdicts('{"verdicts":[{"id":"c1","verdict":"pass"},{"id":"c1","verdict":"fail"}]}', ["c1"])).toEqual(
			[{ id: "c1", verdict: "unknown", reason: "the judge gave conflicting verdicts", synthetic: true }],
		);
		expect(parseVerdicts('{"verdicts":[{"id":"c1","verdict":"Pass","reason":"  "}]}', ["c1"])).toEqual([
			{ id: "c1", verdict: "pass", reason: "judge said pass" },
		]);
	});

	it("resolves keep to the previous verdict, else to unknown", () => {
		const previous = [{ id: "c1", verdict: "pass" as const, reason: "tests ran before" }];
		const reply = '{"verdicts":[{"id":"c1","verdict":"keep","reason":"nothing new"},{"id":"c2","verdict":"keep"}]}';
		expect(parseVerdicts(reply, ids, previous)).toEqual([
			{ id: "c1", verdict: "pass", reason: "tests ran before" },
			{
				id: "c2",
				verdict: "unknown",
				reason: "the judge kept a verdict, but no earlier check gave one",
				synthetic: true,
			},
		]);
		expect(
			parseVerdicts('{"verdicts":[{"id":"c1","verdict":"keep"},{"id":"c1","verdict":"pass"}]}', ["c1"], previous),
		).toEqual([{ id: "c1", verdict: "unknown", reason: "the judge gave conflicting verdicts", synthetic: true }]);
	});

	it("returns undefined for an unreadable reply", () => {
		expect(parseVerdicts("Yes, all good", ids)).toBeUndefined();
		expect(parseVerdicts('{"achieved": true}', ids)).toBeUndefined();
		expect(parseVerdicts('{"verdicts": "pass"}', ids)).toBeUndefined();
	});
});

describe("resolveJudgeModel", () => {
	const judge = { provider: "judge", id: "j" } as never;
	const registry = {
		find: vi.fn((provider: string, id: string) => (provider === "judge" && id === "j" ? judge : undefined)),
	};
	const session = { provider: "test", id: "m" };

	it("refuses a missing, unparsable or unknown key", () => {
		expect(resolveJudgeModel(undefined, registry, session)).toMatchObject({
			ok: false,
			message: expect.stringContaining("no judgeModel"),
		});
		expect(resolveJudgeModel("nokey", registry, session)).toMatchObject({
			ok: false,
			message: expect.stringContaining("not a provider/id"),
		});
		expect(resolveJudgeModel("judge/other", registry, session)).toMatchObject({
			ok: false,
			message: expect.stringContaining("not an available model"),
		});
	});

	it("refuses the session model and accepts a different one", () => {
		expect(resolveJudgeModel("judge/j", registry, { provider: "judge", id: "j" })).toMatchObject({
			ok: false,
			message: expect.stringContaining("is the session model"),
		});
		expect(resolveJudgeModel("judge/j", registry, session)).toEqual({ ok: true, model: judge });
	});
});

describe("lastAssistantText", () => {
	const ctx = (branch: unknown[]) => ({ sessionManager: { getBranch: () => branch } }) as never;

	it("returns the latest assistant text, or empty when it has none", () => {
		expect(lastAssistantText(ctx([assistantText("1", "old"), assistantText("2", "new answer")]))).toBe("new answer");
		expect(lastAssistantText(ctx([assistantText("1", "old"), toolCall("2", "t", "bash", {})]))).toBe("");
		expect(lastAssistantText(ctx([]))).toBe("");
		expect(
			lastAssistantText({
				sessionManager: {
					getBranch: () => {
						throw new Error("boom");
					},
				},
			} as never),
		).toBe("");
	});
});

describe("judgeGoal", () => {
	const criteria: Criterion[] = [{ id: "c1", text: "make tests pass", kind: "judgment" }];
	const evidence: Evidence = { toolCalls: [], finalText: "Tests pass now.", cut: false, omitted: 0 };

	function call(complete: CompleteSimpleFn, signal?: AbortSignal) {
		return judgeGoal({
			completeSimple: complete,
			model,
			sessionId: "sess-goal",
			title: "make tests pass",
			criteria,
			evidence,
			...(signal ? { signal } : {}),
		});
	}

	it("sends the goal, criteria and evidence to a tool-free side call on the judge model", async () => {
		const completeSimple = vi.fn(async () => response('{"verdicts":[{"id":"c1","verdict":"pass","reason":"ran"}]}'));
		const result = await call(completeSimple as never);
		expect(result).toEqual({ ok: true, verdicts: [{ id: "c1", verdict: "pass", reason: "ran" }] });
		const [calledModel, context, options] = completeSimple.mock.calls[0] as unknown as [
			unknown,
			{ systemPrompt: string; messages: { content: string }[]; tools: unknown[] },
			unknown,
		];
		expect(calledModel).toBe(model);
		expect(context.tools).toEqual([]);
		expect(context.systemPrompt).toContain("goal checker");
		expect(context.messages[0].content).toContain('<criterion id="c1">make tests pass</criterion>');
		expect(context.messages[0].content).toContain("Tests pass now.");
		expect(options).toEqual({ sessionId: "sess-goal" });
	});

	it("gives unknown for each criterion on an unreadable reply", async () => {
		expect(await call((async () => response("maybe later")) as never)).toEqual({
			ok: true,
			verdicts: [{ id: "c1", verdict: "unknown", reason: "unreadable judge reply: maybe later", synthetic: true }],
		});
	});

	it("reports aborted, error, empty and thrown judge calls as failed", async () => {
		expect(await call((async () => response("", { stopReason: "aborted" })) as never)).toEqual({
			ok: false,
			message: "judge call aborted",
		});
		expect(
			await call((async () => response("", { stopReason: "error", errorMessage: "rate limited" })) as never),
		).toEqual({ ok: false, message: "rate limited" });
		expect(await call((async () => response("")) as never)).toEqual({ ok: false, message: "judge returned no text" });
		expect(
			await call((async () => {
				throw new Error("network down");
			}) as never),
		).toEqual({ ok: false, message: "network down" });
	});

	it("forwards an abort signal when one is given", async () => {
		const controller = new AbortController();
		const completeSimple = vi.fn(async () => response('{"verdicts":[]}'));
		await call(completeSimple as never, controller.signal);
		const [, , options] = completeSimple.mock.calls[0] as unknown as [unknown, unknown, unknown];
		expect(options).toEqual({ sessionId: "sess-goal", signal: controller.signal });
	});

	it("returns the usage report, falling back to the judge model, and keeps it on an abort", async () => {
		const usage = {
			input: 7,
			output: 2,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 9,
			cost: { input: 0.1, output: 0.1, cacheRead: 0, cacheWrite: 0, total: 0.2 },
		};
		const named = await call((async () =>
			response('{"verdicts":[]}', { usage, provider: "p", model: "m", responseModel: "m-2026" })) as never);
		expect(named.report).toEqual({ provider: "p", model: "m-2026", usage });
		const fallback = await call((async () => response('{"verdicts":[]}', { usage })) as never);
		expect(fallback.report).toEqual({ provider: "judge", model: "j", usage });
		const aborted = await call((async () =>
			response("", { stopReason: "aborted", usage, provider: "p", model: "m" })) as never);
		expect(aborted).toMatchObject({ ok: false, report: { provider: "p", model: "m", usage } });
		const noUsage = await call((async () => response('{"verdicts":[]}')) as never);
		expect(noUsage.report).toBeUndefined();
	});
});
