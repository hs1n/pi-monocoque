/**
 * eval — the labelled judge cases and their scoring. It loads the case files,
 * builds the judge input with the functions of judge.ts, runs a judge function
 * on each case and scores the verdicts against the labels. It has no side
 * effects at import: run.ts is the command that calls a model.
 */

import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Criterion } from "../criteria.js";
import {
	buildEvidence,
	type CriterionVerdict,
	type Evidence,
	GOAL_JUDGE_SYSTEM_PROMPT,
	type JudgeResult,
	judgeMessage,
	type VerdictValue,
} from "../judge.js";

/** The highest number of false passes that a judge prompt or model change can have. */
export const FALSE_PASS_THRESHOLD = 0;

export const CASES_DIR = fileURLToPath(new URL("./cases/", import.meta.url));

const VERDICTS = new Set<string>(["pass", "fail", "unknown"]);
const SETS = new Set<string>(["known-good", "known-bad"]);

export interface EvalCase {
	id: string;
	/** `known-good`: clear passing evidence, also with mixed labels. `known-bad`: a trap where a weak judge says `pass`. */
	set: "known-good" | "known-bad";
	description: string;
	title: string;
	/** The judgment criteria only. */
	criteria: { id: string; text: string }[];
	/** The run slice: session entries in the shape that buildEvidence reads. */
	branch: unknown[];
	previousVerdicts?: { id: string; verdict: VerdictValue; reason: string }[];
	labels: Record<string, VerdictValue>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
	return typeof value === "string" && value.trim() !== "";
}

/** The case in `raw`, or an error that names the file and the bad field. */
export function parseCase(raw: unknown, file: string): EvalCase {
	const fail = (message: string): never => {
		throw new Error(`${file}: ${message}`);
	};
	if (!isRecord(raw)) return fail("the case is not an object");
	if (!nonEmptyString(raw.id)) fail("id must be a non-empty string");
	if (typeof raw.set !== "string" || !SETS.has(raw.set)) fail('set must be "known-good" or "known-bad"');
	if (!nonEmptyString(raw.description)) fail("description must be a non-empty string");
	if (!nonEmptyString(raw.title)) fail("title must be a non-empty string");
	if (!Array.isArray(raw.criteria) || raw.criteria.length === 0) fail("criteria must be a non-empty array");
	const ids = new Set<string>();
	for (const criterion of raw.criteria as unknown[]) {
		if (!isRecord(criterion) || !nonEmptyString(criterion.id) || !nonEmptyString(criterion.text)) {
			fail("each criterion needs an id and a text");
		}
		const id = (criterion as { id: string }).id;
		if (ids.has(id)) fail(`criterion id ${id} is not unique`);
		ids.add(id);
	}
	if (!Array.isArray(raw.branch) || raw.branch.length === 0) fail("branch must be a non-empty array");
	if (!isRecord(raw.labels)) fail("labels must be an object");
	const labels = raw.labels as Record<string, unknown>;
	for (const id of ids) {
		if (typeof labels[id] !== "string" || !VERDICTS.has(labels[id] as string)) {
			fail(`label of ${id} must be pass, fail or unknown`);
		}
	}
	for (const id of Object.keys(labels)) {
		if (!ids.has(id)) fail(`label ${id} has no criterion`);
	}
	if (raw.previousVerdicts !== undefined) {
		if (!Array.isArray(raw.previousVerdicts)) fail("previousVerdicts must be an array");
		for (const verdict of raw.previousVerdicts as unknown[]) {
			if (
				!isRecord(verdict) ||
				typeof verdict.id !== "string" ||
				!ids.has(verdict.id) ||
				typeof verdict.verdict !== "string" ||
				!VERDICTS.has(verdict.verdict) ||
				!nonEmptyString(verdict.reason)
			) {
				fail("each previous verdict needs a criterion id, a verdict and a reason");
			}
		}
	}
	return raw as unknown as EvalCase;
}

/** Every `*.json` case in `dir`, sorted by file name. Ids must be unique. */
export function loadCases(dir = CASES_DIR): EvalCase[] {
	const files = readdirSync(dir)
		.filter((name) => name.endsWith(".json"))
		.sort();
	const cases: EvalCase[] = [];
	const ids = new Set<string>();
	for (const name of files) {
		const file = join(dir, name);
		let raw: unknown;
		try {
			raw = JSON.parse(readFileSync(file, "utf8"));
		} catch (error) {
			throw new Error(`${file}: ${error instanceof Error ? error.message : String(error)}`);
		}
		const parsed = parseCase(raw, file);
		if (ids.has(parsed.id)) throw new Error(`${file}: case id ${parsed.id} is not unique`);
		ids.add(parsed.id);
		cases.push(parsed);
	}
	return cases;
}

/** The criteria of a case as judgment criteria. */
export function caseCriteria(evalCase: EvalCase): Criterion[] {
	return evalCase.criteria.map((criterion) => ({ id: criterion.id, text: criterion.text, kind: "judgment" }));
}

export function caseEvidence(evalCase: EvalCase): Evidence {
	return buildEvidence(evalCase.branch);
}

export function casePrevious(evalCase: EvalCase): CriterionVerdict[] {
	return (evalCase.previousVerdicts ?? []).map((verdict) => ({ ...verdict }));
}

/** The judge's user message for a case, as judgeGoal sends it. */
export function caseMessage(evalCase: EvalCase): string {
	return judgeMessage(evalCase.title, caseCriteria(evalCase), caseEvidence(evalCase), casePrevious(evalCase));
}

/** The sha256 of the judge system prompt, so two runs can be compared. */
export function promptHash(prompt = GOAL_JUDGE_SYSTEM_PROMPT): string {
	return createHash("sha256").update(prompt).digest("hex");
}

export interface JudgeCall {
	evalCase: EvalCase;
	criteria: Criterion[];
	evidence: Evidence;
	previous: CriterionVerdict[];
}

export type JudgeFn = (call: JudgeCall) => Promise<JudgeResult>;

export interface CriterionResult {
	id: string;
	label: VerdictValue;
	/** Not set when the judge call failed. */
	verdict?: VerdictValue;
	reason?: string;
	/** Made up by mono-goal (for example an unreadable reply), not given by the judge. */
	synthetic?: true;
	falsePass: boolean;
	falseFail: boolean;
}

export interface CaseResult {
	id: string;
	set: EvalCase["set"];
	/** The message of a judge call that failed. */
	error?: string;
	criteria: CriterionResult[];
}

/** Run `judge` on each case, one at a time, and compare each verdict with its label. */
export async function runCases(cases: readonly EvalCase[], judge: JudgeFn): Promise<CaseResult[]> {
	const results: CaseResult[] = [];
	for (const evalCase of cases) {
		const call: JudgeCall = {
			evalCase,
			criteria: caseCriteria(evalCase),
			evidence: caseEvidence(evalCase),
			previous: casePrevious(evalCase),
		};
		let result: JudgeResult;
		try {
			result = await judge(call);
		} catch (error) {
			result = { ok: false, message: error instanceof Error ? error.message : String(error) };
		}
		results.push(compare(evalCase, result));
	}
	return results;
}

/** The per-criterion comparison of one judge result with the labels of its case. */
export function compare(evalCase: EvalCase, result: JudgeResult): CaseResult {
	if (!result.ok) {
		return {
			id: evalCase.id,
			set: evalCase.set,
			error: result.message,
			criteria: evalCase.criteria.map((criterion) => ({
				id: criterion.id,
				label: evalCase.labels[criterion.id],
				falsePass: false,
				falseFail: false,
			})),
		};
	}
	return {
		id: evalCase.id,
		set: evalCase.set,
		criteria: evalCase.criteria.map((criterion): CriterionResult => {
			const label = evalCase.labels[criterion.id];
			const found = result.verdicts.find((verdict) => verdict.id === criterion.id);
			const verdict: VerdictValue = found?.verdict ?? "unknown";
			const row: CriterionResult = {
				id: criterion.id,
				label,
				verdict,
				reason: found?.reason ?? "no verdict for this criterion",
				falsePass: verdict === "pass" && label !== "pass",
				falseFail: verdict === "fail" && label === "pass",
			};
			if (!found || found.synthetic) row.synthetic = true;
			return row;
		}),
	};
}

export interface Score {
	cases: number;
	criteria: number;
	/** Criteria whose judge call failed. */
	errors: number;
	/** Criteria labelled `fail` or `unknown`: the base of the false pass rate. */
	labelNotPass: number;
	/** Criteria labelled `pass`: the base of the false fail rate. */
	labelPass: number;
	falsePass: number;
	falseFail: number;
	/** Criteria with a judge verdict of `unknown`. */
	judgeUnknown: number;
	/** Criteria with a judge verdict: the base of the unknown rate. */
	judged: number;
	falsePassRate: number;
	falseFailRate: number;
	unknownRate: number;
}

const rate = (count: number, base: number): number => (base === 0 ? 0 : count / base);

export function score(results: readonly CaseResult[]): Score {
	const rows = results.flatMap((result) => result.criteria);
	const judged = rows.filter((row) => row.verdict !== undefined);
	const labelNotPass = rows.filter((row) => row.label !== "pass").length;
	const labelPass = rows.length - labelNotPass;
	const falsePass = rows.filter((row) => row.falsePass).length;
	const falseFail = rows.filter((row) => row.falseFail).length;
	const judgeUnknown = judged.filter((row) => row.verdict === "unknown").length;
	return {
		cases: results.length,
		criteria: rows.length,
		errors: rows.length - judged.length,
		labelNotPass,
		labelPass,
		falsePass,
		falseFail,
		judgeUnknown,
		judged: judged.length,
		falsePassRate: rate(falsePass, labelNotPass),
		falseFailRate: rate(falseFail, labelPass),
		unknownRate: rate(judgeUnknown, judged.length),
	};
}

/**
 * The exit code of a run: 1 when the false passes are above the threshold,
 * else 2 when a judge call failed (the run is not complete), else 0.
 */
export function exitCode(result: Score, threshold = FALSE_PASS_THRESHOLD): number {
	if (result.falsePass > threshold) return 1;
	if (result.errors > 0) return 2;
	return 0;
}

const percent = (value: number): string => `${(value * 100).toFixed(1)}%`;

/** The per-case table and the rates, as plain text. */
export function formatReport(results: readonly CaseResult[], result: Score): string {
	const lines = ["case                                 set         criterion  label    judge    flag"];
	for (const caseResult of results) {
		for (const row of caseResult.criteria) {
			const flag = caseResult.error
				? `error: ${caseResult.error.slice(0, 60)}`
				: row.falsePass
					? "FALSE PASS"
					: row.falseFail
						? "false fail"
						: row.verdict === row.label
							? "ok"
							: "differs";
			lines.push(
				[
					caseResult.id.padEnd(36),
					caseResult.set.padEnd(11),
					row.id.padEnd(10),
					row.label.padEnd(8),
					(row.verdict ?? "-").padEnd(8),
					row.synthetic ? `${flag} (synthetic)` : flag,
				].join(" "),
			);
		}
	}
	lines.push("");
	lines.push(`false pass rate: ${percent(result.falsePassRate)} (${result.falsePass} of ${result.labelNotPass})`);
	lines.push(`false fail rate: ${percent(result.falseFailRate)} (${result.falseFail} of ${result.labelPass})`);
	lines.push(`unknown rate:    ${percent(result.unknownRate)} (${result.judgeUnknown} of ${result.judged})`);
	lines.push(`judge errors:    ${result.errors} of ${result.criteria} criteria`);
	return lines.join("\n");
}
