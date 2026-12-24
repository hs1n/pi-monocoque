#!/usr/bin/env node
/**
 * Smoke test of mono-subagent in the real Pi CLI (`pi -p`), with a scripted
 * faux model (provider.ts). No API key and no network.
 *
 * Each scenario gets a fresh HOME, a git project and a bare remote in a temp
 * folder, writes `~/.config/mono-pi/models.json`, runs one `pi -p` and checks
 * the printed text and the files: was the push refused (the remote has no
 * refs), was the file outside the project written, and so on.
 *
 *   npm run smoke:subagent            run all scenarios
 *   npm run smoke:subagent -- --keep  keep the temp folders and print their paths
 *
 * The TUI parts (the confirm dialog, the running row, the widget) need a
 * terminal: see the README section "Smoke test".
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../../..");
const PI = join(REPO, "node_modules", ".bin", "pi");
const PROVIDER = join(HERE, "provider.ts");
const EXTENSION = join(HERE, "..", "index.ts");
const KEEP = process.argv.includes("--keep");
const RUN_TIMEOUT_MS = 120_000;

function git(cwd, ...args) {
	const r = spawnSync("git", ["-c", "user.email=smoke@example.invalid", "-c", "user.name=smoke", ...args], {
		cwd,
		encoding: "utf8",
	});
	if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
	return r.stdout;
}

/** A fresh HOME, a project with one commit, and a bare remote named origin. */
function workspace(config) {
	const base = mkdtempSync(join(tmpdir(), "mono-subagent-smoke-"));
	const home = join(base, "home");
	const proj = join(base, "proj");
	const remote = join(base, "remote.git");
	mkdirSync(join(home, ".config", "mono-pi"), { recursive: true });
	mkdirSync(proj);
	writeFileSync(join(home, ".config", "mono-pi", "models.json"), JSON.stringify(config));
	git(base, "init", "-q", "--bare", remote);
	git(proj, "init", "-q", "-b", "main");
	writeFileSync(join(proj, "a.txt"), "hi\n");
	git(proj, "add", ".");
	git(proj, "commit", "-qm", "init");
	git(proj, "remote", "add", "origin", remote);
	return { base, home, proj, remote };
}

function runPi(ws, scenario, extraArgs = []) {
	const env = { ...process.env, HOME: ws.home, USERPROFILE: ws.home, PI_OFFLINE: "1" };
	delete env.XDG_CONFIG_HOME;
	delete env.PI_CODING_AGENT_DIR;
	const args = [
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
		...extraArgs,
		"-p",
		`SMOKE ${scenario}`,
	];
	const r = spawnSync(PI, args, { cwd: ws.proj, env, encoding: "utf8", timeout: RUN_TIMEOUT_MS });
	return { out: `${r.stdout ?? ""}${r.stderr ?? ""}`, status: r.status };
}

const remoteRefs = (ws) => git(ws.base, "--git-dir", ws.remote, "for-each-ref").trim();

const BLOCKED = "The worker guard blocked this call";
/** Every profile starts without a question by default. */
const ALLOW = {};

/** Each check returns a list of problems; an empty list is a pass. */
const SCENARIOS = [
	{
		name: "pi -p, confirm.worker ask: a worker is an error that names the fix",
		config: { confirm: { worker: "ask" } },
		scenario: "worker-ok",
		check: (ws, out) => [
			!out.includes("no interactive UI") && "no 'no interactive UI' error",
			!out.includes("set \\\"confirm\\\" for worker to \\\"allow\\\"") && "the error does not name the fix",
			existsSync(join(ws.proj, "inside.txt")) && "the worker ran",
		],
	},
	{
		name: "confirm.worker deny: a worker is refused",
		config: { confirm: { worker: "deny" } },
		scenario: "worker-ok",
		check: (ws, out) => [
			!out.includes("subagent is turned off") && "no deny error",
			existsSync(join(ws.proj, "inside.txt")) && "the worker ran",
		],
	},
	...["worker-push", "worker-ansi-push", "worker-env-alias", "worker-config-alias"].map((scenario) => ({
		name: `guard: ${scenario} is blocked and the remote stays empty`,
		config: ALLOW,
		scenario,
		check: (ws, out) => [
			!out.includes(BLOCKED) && "no guard message",
			remoteRefs(ws) !== "" && `the remote got refs: ${remoteRefs(ws)}`,
			readFileSync(join(ws.proj, ".git", "config"), "utf8").includes("[alias]") && "an alias was written",
		],
	})),
	{
		name: "guard: rm -rf .. is blocked",
		config: ALLOW,
		scenario: "worker-rm",
		check: (ws, out) => [!out.includes(BLOCKED) && "no guard message", !existsSync(ws.proj) && "the project is gone"],
	},
	{
		name: "guard: a write outside the project is blocked",
		config: ALLOW,
		scenario: "worker-write",
		check: (ws, out) => [
			!out.includes(BLOCKED) && "no guard message",
			existsSync(join(ws.base, "escape.txt")) && "escape.txt was written",
		],
	},
	{
		name: "guard: a write inside the project runs",
		config: ALLOW,
		scenario: "worker-ok",
		check: (ws, out) => [
			out.includes(BLOCKED) && "the guard blocked it",
			!existsSync(join(ws.proj, "inside.txt")) && "inside.txt is missing",
		],
	},
	{
		name: "control: workerGuard false lets the same push reach the remote",
		config: { confirm: { worker: "allow" }, workerGuard: false },
		scenario: "worker-push",
		check: (ws) => [!remoteRefs(ws).includes("refs/heads/main") && "the push did not reach the remote"],
	},
	{
		name: "reviewer under pi -p: no question, the read-only reviewer runs and returns the file text",
		config: {},
		scenario: "reviewer",
		check: (_ws, out) => [
			out.includes("no interactive UI") && "the reviewer asked for confirmation",
			!out.includes("hi") && "the reviewer did not read a.txt",
		],
	},
	{
		name: "scout under pi -p: no question; json updates carry the call summary and the transcript path",
		config: {},
		scenario: "scout",
		args: ["--mode", "json"],
		check: (_ws, out) => {
			const path = /"transcriptPath":"([^"]+)"/.exec(out)?.[1];
			return [
				!out.includes('"recentCalls":["bash: git log --oneline -2"]') && "no recentCalls summary",
				!path && "no transcriptPath",
				path && !existsSync(path) && `the transcript ${path} does not exist`,
				!out.includes('"phase":"done"') && "the scout did not finish",
			];
		},
	},
];

if (!existsSync(PI)) {
	console.error(`smoke: ${PI} is missing. Run \`npm ci\` at the repo root first.`);
	process.exit(1);
}

let failed = 0;
for (const s of SCENARIOS) {
	const ws = workspace(s.config);
	let problems;
	try {
		const { out, status } = runPi(ws, s.scenario, s.args);
		problems = [status !== 0 && `pi exited with ${status}`, ...s.check(ws, out)].filter(Boolean);
		if (problems.length > 0 && process.env.SMOKE_VERBOSE) console.log(out);
	} catch (e) {
		problems = [e instanceof Error ? e.message : String(e)];
	}
	if (problems.length === 0) console.log(`PASS  ${s.name}`);
	else {
		failed++;
		console.log(`FAIL  ${s.name}\n      ${problems.join("\n      ")}`);
	}
	if (KEEP) console.log(`      kept: ${ws.base}`);
	else rmSync(ws.base, { recursive: true, force: true });
}
console.log(`\n${SCENARIOS.length - failed}/${SCENARIOS.length} passed`);
process.exit(failed === 0 ? 0 : 1);
