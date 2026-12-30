#!/usr/bin/env node
/**
 * Smoke test of mono-loop in the real Pi CLI (`pi --mode rpc`), with a scripted
 * faux model (provider.ts). No API key and no network.
 *
 * `pi -p` exits after one run, and a loop needs a session that stays open. Thus
 * each scenario starts one `pi --mode rpc` process with a fresh HOME. It writes
 * JSONL commands to stdin and reads the JSONL records on stdout (split only on
 * LF). The checks use the records: `agent_start`, `agent_settled`, the custom
 * `mono-loop` messages, the assistant replies, and the `notify` and
 * `setStatus` requests of the extension UI.
 *
 *   npm run smoke:loop            run all scenarios (about 2 minutes)
 *   npm run smoke:loop -- --keep  keep the temp folders (with events.jsonl and stderr.log)
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../../..");
const PI = join(REPO, "node_modules", ".bin", "pi");
const PROVIDER = join(HERE, "provider.ts");
const EXTENSION = join(HERE, "..", "index.ts");
const KEEP = process.argv.includes("--keep");
/** The time after a stop or a pause in which no new loop turn must start. */
const QUIET_MS = 10_000;
/** The time to wait for one record that comes at once (a reply, a notice). */
const SHORT_MS = 20_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A fresh HOME with an optional mono-loop config, and an empty project folder. */
function workspace(config) {
	const base = mkdtempSync(join(tmpdir(), "mono-loop-smoke-"));
	const home = join(base, "home");
	const proj = join(base, "proj");
	mkdirSync(join(home, ".config", "mono-loop"), { recursive: true });
	mkdirSync(proj);
	if (config) writeFileSync(join(home, ".config", "mono-loop", "config.json"), JSON.stringify(config));
	return { base, home, proj };
}

/** One `pi --mode rpc` process. Each stdout record is kept with its arrival time. */
class Rpc {
	constructor(ws) {
		const env = { ...process.env, HOME: ws.home, USERPROFILE: ws.home, PI_OFFLINE: "1" };
		delete env.XDG_CONFIG_HOME;
		delete env.PI_CODING_AGENT_DIR;
		const args = [
			"--mode",
			"rpc",
			"--no-session",
			"--no-extensions",
			"-e",
			PROVIDER,
			"-e",
			EXTENSION,
			"--model",
			"smoke/m",
			"--no-skills",
			"--no-prompt-templates",
			"--no-context-files",
		];
		this.records = [];
		this.stderr = "";
		this.waiters = new Set();
		this.seq = 0;
		this.exited = false;
		this.child = spawn(PI, args, { cwd: ws.proj, env, stdio: ["pipe", "pipe", "pipe"] });
		// A scenario that lost the race to its timeout can still write after the exit.
		this.child.stdin.on("error", () => {});
		this.exit = new Promise((r) =>
			this.child.on("exit", () => {
				this.exited = true;
				r();
			}),
		);
		let buf = Buffer.alloc(0);
		this.child.stdout.on("data", (chunk) => {
			buf = Buffer.concat([buf, chunk]);
			for (let nl = buf.indexOf(10); nl >= 0; nl = buf.indexOf(10)) {
				const line = buf.subarray(0, nl).toString("utf8").replace(/\r$/, "");
				buf = buf.subarray(nl + 1);
				if (line.trim() === "") continue;
				let rec;
				try {
					rec = JSON.parse(line);
				} catch {
					rec = { type: "unparsed", line };
				}
				rec._t = Date.now();
				this.records.push(rec);
				for (const w of this.waiters) w();
			}
		});
		this.child.stderr.on("data", (chunk) => {
			this.stderr += chunk.toString("utf8");
		});
	}

	send(cmd) {
		const id = `c${++this.seq}`;
		this.child.stdin.write(`${JSON.stringify({ id, ...cmd })}\n`);
		return id;
	}

	/** The first record from index `from` on that matches, or an error after `ms`. */
	waitFor(pred, ms, what, from = 0) {
		return new Promise((resolveWait, rejectWait) => {
			const scan = () => {
				for (let i = from; i < this.records.length; i++) {
					if (pred(this.records[i])) {
						cleanup();
						resolveWait({ rec: this.records[i], index: i });
						return true;
					}
				}
				return false;
			};
			const timer = setTimeout(() => {
				cleanup();
				rejectWait(new Error(`timeout after ${ms / 1000} s: ${what}`));
			}, ms);
			const cleanup = () => {
				clearTimeout(timer);
				this.waiters.delete(scan);
			};
			if (!scan()) this.waiters.add(scan);
		});
	}

	/**
	 * Send `/loop <args>` and require a handled prompt. Return the record count before the send:
	 * a notice of the command can come before its response.
	 */
	async loop(args) {
		const before = this.records.length;
		const id = this.send({ type: "prompt", message: `/loop${args ? ` ${args}` : ""}` });
		const { rec } = await this.waitFor((r) => r.type === "response" && r.id === id, SHORT_MS, `response ${id}`);
		if (!rec.success || rec.data?.disposition !== "handled") {
			throw new Error(`/loop ${args} was not handled by an extension: ${JSON.stringify(rec)}`);
		}
		return before;
	}

	/** The first notify from index `from` on whose text matches `re`. */
	async notice(re, from, ms = SHORT_MS) {
		const { rec, index } = await this.waitFor(
			(r) => r.type === "extension_ui_request" && r.method === "notify" && re.test(r.message ?? ""),
			ms,
			`a notice that matches ${re}`,
			from,
		);
		return { text: rec.message, index, t: rec._t };
	}

	/** Close stdin, wait for an orderly exit, then force it. */
	async close() {
		if (this.exited) return;
		this.child.stdin.end();
		await Promise.race([this.exit, sleep(5_000)]);
		if (!this.exited) this.child.kill("SIGTERM");
		await Promise.race([this.exit, sleep(3_000)]);
		if (!this.exited) this.child.kill("SIGKILL");
		await this.exit;
	}
}

const isLoopMessage = (turn) => (r) =>
	r.type === "message_end" && r.message?.customType === "mono-loop" && r.message?.details?.turn === turn;
const isAssistantEnd = (r) => r.type === "message_end" && r.message?.role === "assistant";
const assistantText = (r) =>
	(r.message?.content ?? [])
		.filter((c) => c.type === "text")
		.map((c) => c.text)
		.join("");
const countFrom = (rpc, from, pred) => rpc.records.slice(from).filter(pred).length;

/** The time is up, and no new loop turn or run started since index `from`. */
async function expectQuiet(rpc, from, problems, what) {
	await sleep(QUIET_MS);
	const runs = countFrom(rpc, from, (r) => r.type === "agent_start");
	const turns = countFrom(rpc, from, (r) => r.type === "message_end" && r.message?.customType === "mono-loop");
	if (runs > 0 || turns > 0) problems.push(`${what}: ${runs} run(s) and ${turns} loop turn(s) started in ${QUIET_MS / 1000} s`);
}

/** Scenario 1 (and 4): a fixed loop of two turns, the status view between them, and the stop at maxTurns. */
async function fixed(rpc, problems) {
	const start = await rpc.loop("1m SMOKE fixed");
	await rpc.notice(/^Loop started \(every 1m; at most 2 turns/, start);
	const m1 = await rpc.waitFor(isLoopMessage(1), SHORT_MS, "loop turn 1", start);
	const a1 = await rpc.waitFor(isAssistantEnd, SHORT_MS, "the reply to turn 1", m1.index);
	if (!assistantText(a1.rec).includes("SAW: Loop turn 1 of at most 2")) {
		problems.push(`the model did not see the turn 1 header: ${assistantText(a1.rec)}`);
	}
	const s1 = await rpc.waitFor((r) => r.type === "agent_settled", SHORT_MS, "the settle of turn 1", m1.index);
	await rpc.waitFor(
		(r) => r.method === "setStatus" && r.statusKey === "mono-loop" && /^loop #1 · next /.test(r.statusText ?? ""),
		SHORT_MS,
		"the status line 'loop #1 · next ...'",
		m1.index,
	);

	// Scenario 4: the status view between the turns.
	const st = await rpc.loop("");
	const view = await rpc.notice(/^Loop \(/, st);
	for (const [re, what] of [
		[/^Loop \(every 1m, started \d\d:\d\d\): SMOKE fixed$/m, "the mode and the prompt"],
		[/Turns: 1 of at most 2\./, "the turn count"],
		[/Next: \d\d:\d\d \(in \d+[sm]\)\./, "the next fire time"],
	]) {
		if (!re.test(view.text)) problems.push(`/loop status: no ${what} in ${JSON.stringify(view.text)}`);
	}

	const m2 = await rpc.waitFor(isLoopMessage(2), 100_000, "loop turn 2", s1.index);
	const r2 = await rpc.waitFor((r) => r.type === "agent_start", SHORT_MS, "the run of turn 2", s1.index + 1);
	const gap = (r2.rec._t - s1.rec._t) / 1000;
	if (gap < 55 || gap > 90) problems.push(`turn 2 started ${gap.toFixed(1)} s after turn 1 settled (want 55..90 s)`);
	const a2 = await rpc.waitFor(isAssistantEnd, SHORT_MS, "the reply to turn 2", m2.index);
	if (!assistantText(a2.rec).includes("SAW: Loop turn 2 of at most 2")) {
		problems.push(`the model did not see the turn 2 header: ${assistantText(a2.rec)}`);
	}
	const stop = await rpc.notice(/^Loop stopped: it sent 2 turns \(maxTurns 2\)/, m2.index);
	await rpc.waitFor(
		(r) => r.method === "setStatus" && r.statusKey === "mono-loop" && r.statusText === undefined,
		SHORT_MS,
		"the status line cleared",
		m2.index,
	);
	await expectQuiet(rpc, stop.index, problems, "after the maxTurns stop");

	// The loop is off: the status view says so, and /loop off finds no loop.
	await rpc.notice(/^No loop runs\. Start one/, await rpc.loop(""));
	await rpc.notice(/^No loop runs\.$/, await rpc.loop("off"));
	return `gap ${gap.toFixed(1)} s`;
}

/** Scenario 2: a self-paced loop that the model stops with loop_next. */
async function self(rpc, problems) {
	const start = await rpc.loop("SMOKE self");
	await rpc.notice(/^Loop started \(self-paced;/, start);
	const m1 = await rpc.waitFor(isLoopMessage(1), SHORT_MS, "loop turn 1", start);
	const tool = await rpc.waitFor(
		(r) => r.type === "tool_execution_end" && r.toolName === "loop_next",
		SHORT_MS,
		"the loop_next result",
		m1.index,
	);
	if (tool.rec.isError) problems.push(`loop_next failed: ${JSON.stringify(tool.rec.result).slice(0, 300)}`);
	const stop = await rpc.notice(/^Loop stopped by the model: smoke done$/, m1.index);
	await expectQuiet(rpc, stop.index, problems, "after the model's stop");
	await rpc.notice(/^No loop runs\. Start one/, await rpc.loop(""));
	return "";
}

/** Scenario 3: an abort pauses the loop; /loop off then stops it. */
async function pause(rpc, problems) {
	const start = await rpc.loop("1m SMOKE pause");
	const m1 = await rpc.waitFor(isLoopMessage(1), SHORT_MS, "loop turn 1", start);
	await rpc.waitFor(
		(r) => r.type === "tool_execution_start" && r.toolName === "bash",
		SHORT_MS,
		"the bash call",
		m1.index,
	);
	const abort = rpc.send({ type: "abort" });
	await rpc.waitFor((r) => r.type === "response" && r.id === abort, SHORT_MS, "the abort response");
	const settled = await rpc.waitFor((r) => r.type === "agent_settled", SHORT_MS, "the settle", m1.index);
	if (settled.rec.aborted !== true) problems.push("agent_settled is not aborted");
	const paused = await rpc.notice(/^Loop paused\. \/loop resume to go on/, m1.index);
	await expectQuiet(rpc, paused.index, problems, "after the pause");
	const view = await rpc.notice(/^Loop \(/, await rpc.loop(""));
	if (!/Next: paused \(\/loop resume to go on\)\./.test(view.text)) {
		problems.push(`/loop status does not say paused: ${JSON.stringify(view.text)}`);
	}
	await rpc.notice(/^Loop stopped\. The current run continues\.$/, await rpc.loop("off"));
	await rpc.notice(/^No loop runs\. Start one/, await rpc.loop(""));
	return "";
}

const SCENARIOS = [
	{ name: "self-paced: loop_next stop ends the loop after one turn", config: undefined, run: self, timeoutMs: 60_000 },
	{ name: "pause: an abort pauses the loop, /loop off stops it", config: undefined, run: pause, timeoutMs: 60_000 },
	{
		name: "fixed 1m, maxTurns 2: two turns 60 s apart, /loop status between, stop at the limit",
		config: { maxTurns: 2 },
		run: fixed,
		timeoutMs: 180_000,
	},
];

if (!existsSync(PI)) {
	console.error(`smoke: ${PI} is missing. Run \`npm ci\` at the repo root first.`);
	process.exit(1);
}

const began = Date.now();
let failed = 0;
for (const s of SCENARIOS) {
	const ws = workspace(s.config);
	const rpc = new Rpc(ws);
	const problems = [];
	let note = "";
	let timer;
	try {
		note = await Promise.race([
			s.run(rpc, problems),
			new Promise((_, reject) => {
				timer = setTimeout(() => reject(new Error(`scenario timeout after ${s.timeoutMs / 1000} s`)), s.timeoutMs);
			}),
			rpc.exit.then(() => {
				throw new Error("pi exited early");
			}),
		]);
	} catch (e) {
		problems.push(e instanceof Error ? e.message : String(e));
	} finally {
		clearTimeout(timer);
		await rpc.close();
	}
	writeFileSync(join(ws.base, "events.jsonl"), rpc.records.map((r) => JSON.stringify(r)).join("\n"));
	writeFileSync(join(ws.base, "stderr.log"), rpc.stderr);
	if (problems.length === 0) console.log(`PASS  ${s.name}${note ? ` (${note})` : ""}`);
	else {
		failed++;
		console.log(`FAIL  ${s.name}\n      ${problems.join("\n      ")}`);
		if (rpc.stderr.trim()) console.log(`      stderr: ${rpc.stderr.trim().slice(-1500)}`);
	}
	if (KEEP) console.log(`      kept: ${ws.base}`);
	else rmSync(ws.base, { recursive: true, force: true });
}
console.log(
	`\n${SCENARIOS.length - failed}/${SCENARIOS.length} passed in ${Math.round((Date.now() - began) / 1000)} s`,
);
process.exit(failed === 0 ? 0 : 1);
