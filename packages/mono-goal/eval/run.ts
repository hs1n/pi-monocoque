/**
 * The judge eval command. It runs the goal judge on each labelled case and
 * prints the false pass rate, the false fail rate and the unknown rate. It
 * calls a paid model, so it is not in `npm test` or in a hook.
 *
 *   npm run eval:goal-judge                          judge with judgeModel from ~/.config/mono-goal/config.json
 *   npm run eval:goal-judge -- --model provider/id   judge with this model
 *   npm run eval:goal-judge -- --dry-run             print each judge input; no model call
 *
 * The model comes from the Pi model runtime of `@earendil-works/pi-coding-agent`,
 * with the Pi credentials and models.json of the agent folder. A model that only
 * an extension registers is not found here.
 *
 * Exit codes: 0 clean; 1 false passes above FALSE_PASS_THRESHOLD; 2 a judge call
 * failed or no judge model is usable.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveSideCall } from "@hs1n/mono-sidecall";
import { loadGoalConfig } from "../config.js";
import { judgeGoal, resolveJudgeModel } from "../judge.js";
import {
	caseMessage,
	exitCode,
	FALSE_PASS_THRESHOLD,
	formatReport,
	loadCases,
	promptHash,
	runCases,
	score,
} from "./eval.js";

const REPO = fileURLToPath(new URL("../../../", import.meta.url));

function argValue(args: readonly string[], name: string): string | undefined {
	const index = args.indexOf(name);
	return index >= 0 ? args[index + 1] : undefined;
}

async function main(args: readonly string[]): Promise<number> {
	const cases = loadCases();
	const hash = promptHash();
	if (args.includes("--dry-run")) {
		console.log(`dry run: ${cases.length} cases, prompt sha256 ${hash}, no model call`);
		for (const evalCase of cases) {
			console.log(`\n=== ${evalCase.id} (${evalCase.set}) ===`);
			console.log(caseMessage(evalCase));
		}
		return 0;
	}

	const key = argValue(args, "--model") ?? loadGoalConfig().judgeModel;
	const { ModelRegistry, ModelRuntime } = await import("@earendil-works/pi-coding-agent");
	const registry = new ModelRegistry(await ModelRuntime.create());
	const resolved = resolveJudgeModel(key, registry, undefined);
	if (!resolved.ok) {
		console.error(`${resolved.message}. Use --model provider/id, or --dry-run.`);
		return 2;
	}
	const completeSimple = resolveSideCall(registry);
	if (!completeSimple) {
		console.error("this Pi version has no model runtime facade");
		return 2;
	}
	const model = resolved.model;
	const modelId = `${model.provider}/${model.id}`;
	console.log(`judge ${modelId}, ${cases.length} cases, prompt sha256 ${hash}`);

	const results = await runCases(cases, (call) =>
		judgeGoal({
			completeSimple,
			model,
			sessionId: `mono-goal-eval-${call.evalCase.id}`,
			title: call.evalCase.title,
			criteria: call.criteria,
			evidence: call.evidence,
			previous: call.previous,
		}),
	);
	const result = score(results);
	console.log(formatReport(results, result));

	const timestamp = new Date().toISOString();
	const dir = join(REPO, ".artifacts", "mono-goal-eval");
	mkdirSync(dir, { recursive: true });
	const file = join(dir, `${timestamp.replace(/[:.]/g, "-")}.json`);
	writeFileSync(
		file,
		`${JSON.stringify(
			{ model: modelId, promptSha256: hash, timestamp, threshold: FALSE_PASS_THRESHOLD, score: result, results },
			null,
			"\t",
		)}\n`,
	);
	console.log(`result: ${file}`);
	const code = exitCode(result);
	if (code === 1) console.error(`${result.falsePass} false passes: the threshold is ${FALSE_PASS_THRESHOLD}`);
	if (code === 2) console.error(`${result.errors} criteria have no verdict: a judge call failed`);
	return code;
}

main(process.argv.slice(2)).then(
	(code) => {
		process.exitCode = code;
	},
	(error: unknown) => {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 2;
	},
);
