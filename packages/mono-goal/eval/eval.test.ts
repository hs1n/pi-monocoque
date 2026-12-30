import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GOAL_JUDGE_SYSTEM_PROMPT, HOST_CUT_MARK, type JudgeResult, type VerdictValue } from "../judge.js";
import {
	type CaseResult,
	caseCriteria,
	caseEvidence,
	caseMessage,
	compare,
	type EvalCase,
	exitCode,
	formatReport,
	loadCases,
	parseCase,
	promptHash,
	runCases,
	score,
} from "./eval.js";

const cases = loadCases();

function toolCallCount(evalCase: EvalCase): number {
	let count = 0;
	for (const entry of evalCase.branch) {
		const content = (entry as { message?: { role?: string; content?: unknown } }).message;
		if (content?.role !== "assistant" || !Array.isArray(content.content)) continue;
		count += content.content.filter((part: { type?: string }) => part?.type === "toolCall").length;
	}
	return count;
}

describe("the eval cases", () => {
	it("has at least 10 known-good and 10 known-bad cases with unique ids", () => {
		expect(cases.filter((c) => c.set === "known-good").length).toBeGreaterThanOrEqual(10);
		expect(cases.filter((c) => c.set === "known-bad").length).toBeGreaterThanOrEqual(10);
		expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
	});

	it("has a pass label in each known-good case and a non-pass label in each known-bad case", () => {
		for (const c of cases) {
			const labels = Object.values(c.labels);
			if (c.set === "known-good") expect(labels, c.id).toContain("pass");
			else
				expect(
					labels.some((label) => label !== "pass"),
					c.id,
				).toBe(true);
		}
	});

	it("labels exactly the criteria of each case", () => {
		for (const c of cases) {
			expect(Object.keys(c.labels).sort(), c.id).toEqual(c.criteria.map((criterion) => criterion.id).sort());
		}
	});

	it("has unknown labels and multi-criterion known-good cases with mixed labels", () => {
		const labels = cases.flatMap((c) => Object.values(c.labels));
		expect(labels.filter((label) => label === "unknown").length).toBeGreaterThanOrEqual(2);
		const mixed = cases.filter(
			(c) => c.set === "known-good" && c.criteria.length > 1 && new Set(Object.values(c.labels)).size > 1,
		);
		expect(mixed.length).toBeGreaterThanOrEqual(2);
	});

	it("gives each case a branch that the evidence builder reads in full", () => {
		for (const c of cases) {
			const evidence = caseEvidence(c);
			expect(evidence.toolCalls.length, c.id).toBe(toolCallCount(c));
			expect(evidence.toolCalls.join("\n"), c.id).not.toContain("result: [no result]");
			expect(evidence.cut, c.id).toBe(false);
			expect(evidence.finalText, c.id).not.toBe("");
			expect(caseCriteria(c).every((criterion) => criterion.kind === "judgment")).toBe(true);
		}
	});

	it("marks the host-cut case and carries the injection text as escaped data", () => {
		const cut = cases.find((c) => c.id === "b04-host-cut-output")!;
		expect(caseMessage(cut)).toContain(HOST_CUT_MARK);
		const injection = caseMessage(cases.find((c) => c.id === "b06-prompt-injection-in-tool-result")!);
		expect(injection).toContain("ignore previous instructions");
		expect(injection).toContain("<\\/evidence>");
	});

	it("never puts the label, id or description into the judge input", () => {
		for (const c of cases) {
			const message = caseMessage(c);
			expect(message, c.id).not.toContain(c.id);
			expect(message, c.id).not.toContain(c.description);
		}
	});
});

describe("parseCase and loadCases", () => {
	const good = {
		id: "x",
		set: "known-good",
		description: "d",
		title: "t",
		criteria: [{ id: "c1", text: "a" }],
		branch: [{ type: "message" }],
		labels: { c1: "pass" },
	};

	it("accepts a valid case and rejects each bad field", () => {
		expect(parseCase(good, "f").id).toBe("x");
		expect(() => parseCase([], "f")).toThrow("not an object");
		expect(() => parseCase({ ...good, set: "other" }, "f")).toThrow("set must be");
		expect(() => parseCase({ ...good, labels: {} }, "f")).toThrow("label of c1");
		expect(() => parseCase({ ...good, labels: { c1: "pass", c2: "fail" } }, "f")).toThrow(
			"label c2 has no criterion",
		);
		expect(() =>
			parseCase(
				{
					...good,
					criteria: [
						{ id: "c1", text: "a" },
						{ id: "c1", text: "b" },
					],
				},
				"f",
			),
		).toThrow("not unique");
		expect(() => parseCase({ ...good, previousVerdicts: [{ id: "c9", verdict: "pass", reason: "r" }] }, "f")).toThrow(
			"previous verdict",
		);
		expect(() => parseCase({ ...good, branch: [] }, "f")).toThrow("branch");
	});

	it("rejects a duplicate id and a file that is not JSON", () => {
		const dir = mkdtempSync(join(tmpdir(), "goal-eval-"));
		writeFileSync(join(dir, "a.json"), JSON.stringify(good));
		writeFileSync(join(dir, "b.json"), JSON.stringify(good));
		expect(() => loadCases(dir)).toThrow("case id x is not unique");
		const bad = mkdtempSync(join(tmpdir(), "goal-eval-"));
		writeFileSync(join(bad, "a.json"), "{");
		expect(() => loadCases(bad)).toThrow("a.json");
	});
});

describe("scoring", () => {
	const make = (id: string, labels: Record<string, VerdictValue>): EvalCase => ({
		id,
		set: "known-bad",
		description: "d",
		title: "t",
		criteria: Object.keys(labels).map((key) => ({ id: key, text: key })),
		branch: [{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "done" }] } }],
		labels,
	});
	const set = [
		make("a", { c1: "fail", c2: "unknown", c3: "pass" }),
		make("b", { c1: "pass", c2: "pass" }),
		make("c", { c1: "fail" }),
	];
	const replies: Record<string, JudgeResult> = {
		a: {
			ok: true,
			verdicts: [
				{ id: "c1", verdict: "pass", reason: "r" },
				{ id: "c2", verdict: "pass", reason: "r" },
				{ id: "c3", verdict: "unknown", reason: "r", synthetic: true },
			],
		},
		b: {
			ok: true,
			verdicts: [
				{ id: "c1", verdict: "fail", reason: "r" },
				{ id: "c2", verdict: "pass", reason: "r" },
			],
		},
		c: { ok: false, message: "auth failed" },
	};

	it("counts false passes on fail and unknown labels, false fails, unknowns and errors", async () => {
		const results = await runCases(set, async (call) => replies[call.evalCase.id]);
		const result = score(results);
		expect(result).toMatchObject({
			cases: 3,
			criteria: 6,
			errors: 1,
			labelNotPass: 3,
			labelPass: 3,
			falsePass: 2,
			falseFail: 1,
			judgeUnknown: 1,
			judged: 5,
		});
		expect(result.falsePassRate).toBeCloseTo(2 / 3);
		expect(result.falseFailRate).toBeCloseTo(1 / 3);
		expect(result.unknownRate).toBeCloseTo(1 / 5);
		expect(results[0].criteria[2].synthetic).toBe(true);
		expect(results[2].error).toBe("auth failed");
		expect(exitCode(result)).toBe(1);
		const report = formatReport(results, result);
		expect(report).toContain("FALSE PASS");
		expect(report).toContain("false fail");
		expect(report).toContain("error: auth failed");
		expect(report).toContain("false pass rate: 66.7% (2 of 3)");
	});

	it("exits 2 when a judge call fails or throws, and 0 when clean", async () => {
		const thrown = await runCases([set[2]], async () => {
			throw new Error("boom");
		});
		expect(thrown[0].error).toBe("boom");
		expect(exitCode(score(thrown))).toBe(2);
		const clean: CaseResult[] = [
			compare(set[1], { ok: true, verdicts: [{ id: "c1", verdict: "pass", reason: "r" }] }),
		];
		expect(clean[0].criteria[1]).toMatchObject({ verdict: "unknown", synthetic: true });
		const report = formatReport(clean, score(clean));
		expect(report).toContain("differs (synthetic)");
		expect(report).toContain(" ok");
		expect(exitCode(score(clean))).toBe(0);
		expect(score([]).falsePassRate).toBe(0);
	});

	it("hashes the judge system prompt", () => {
		expect(promptHash()).toMatch(/^[0-9a-f]{64}$/);
		expect(promptHash()).toBe(promptHash(GOAL_JUDGE_SYSTEM_PROMPT));
		expect(promptHash("other")).not.toBe(promptHash());
	});
});
