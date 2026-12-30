/**
 * Child transcripts against a REAL Pi child session — only the model is faux.
 * Proves that Pi writes a normal session file into `transcriptDir`, and that
 * the path comes back only when the file exists.
 */

import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { type ModelRegistry, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PROFILES } from "./profiles.js";
import { runProfile } from "./runner.js";
import { transcriptDir } from "./transcripts.js";

let home: string;
let agentDir: string;
let cwd: string;
let prevOffline: string | undefined;

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "mono-subagent-transcript-"));
	agentDir = join(home, "agent");
	cwd = join(home, "cwd");
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(cwd, { recursive: true });
	writeFileSync(join(agentDir, "auth.json"), "{}");
	prevOffline = process.env.PI_OFFLINE;
	process.env.PI_OFFLINE = "1";
});

afterEach(() => {
	if (prevOffline === undefined) delete process.env.PI_OFFLINE;
	else process.env.PI_OFFLINE = prevOffline;
	rmSync(home, { recursive: true, force: true });
});

async function launcher() {
	const faux = fauxProvider({ provider: "faux", models: [{ id: "child" }] });
	const runtime = await ModelRuntime.create({
		authPath: join(agentDir, "auth.json"),
		modelsPath: join(agentDir, "models.json"),
	});
	runtime.registerNativeProvider(faux.provider);
	const registry = {
		runtime,
		find: (provider: string, id: string) => (provider === "faux" ? faux.getModel(id) : undefined),
	} as unknown as ModelRegistry;
	return { faux, registry };
}

describe("runProfile transcripts (real child session)", () => {
	it("writes a Pi session file into transcriptDir with the child's text and the parent link", async () => {
		const { faux, registry } = await launcher();
		faux.setResponses([fauxAssistantMessage("TRANSCRIPT-MARKER verdict")]);
		const dir = transcriptDir(agentDir, "parent-123");
		const result = await runProfile({
			profile: PROFILES.scout,
			prompt: "look around",
			cwd,
			agentDir,
			modelRegistry: registry,
			model: faux.getModel(),
			thinking: "off",
			transcriptDir: dir,
			parentSessionFile: "/sessions/parent-123.jsonl",
		});

		expect(result.stopReason).toBe("stop");
		expect(result.transcriptPath).toBeDefined();
		const path = result.transcriptPath as string;
		expect(dirname(path)).toBe(join(agentDir, "subagents", "parent-123"));
		expect(path.endsWith(".jsonl")).toBe(true);
		const lines = readFileSync(path, "utf8").trim().split("\n");
		const header = JSON.parse(lines[0]);
		expect(header).toMatchObject({ type: "session", parentSession: "/sessions/parent-123.jsonl" });
		const body = lines.slice(1).join("\n");
		expect(body).toContain("look around");
		expect(body).toContain("TRANSCRIPT-MARKER verdict");
	});

	it.skipIf(process.platform === "win32")("makes the transcript folders 0700", async () => {
		const { faux, registry } = await launcher();
		faux.setResponses([fauxAssistantMessage("done")]);
		const dir = transcriptDir(agentDir, "parent-mode");
		await runProfile({
			profile: PROFILES.scout,
			prompt: "x",
			cwd,
			agentDir,
			modelRegistry: registry,
			model: faux.getModel(),
			thinking: "off",
			transcriptDir: dir,
		});
		expect(statSync(dir).mode & 0o777).toBe(0o700);
		expect(statSync(dirname(dir)).mode & 0o777).toBe(0o700);
	});

	it.skipIf(process.platform === "win32")(
		"sets an existing folder to 0700 only when it holds nothing but transcripts",
		async () => {
			const { faux, registry } = await launcher();
			const own = join(home, "own");
			const shared = join(home, "shared");
			for (const folder of [own, shared]) {
				mkdirSync(folder);
				chmodSync(folder, 0o755);
				writeFileSync(join(folder, "old_child.jsonl"), "{}\n");
			}
			writeFileSync(join(shared, "notes.txt"), "the user's file");
			for (const folder of [own, shared]) {
				faux.setResponses([fauxAssistantMessage("done")]);
				await runProfile({
					profile: PROFILES.scout,
					prompt: "x",
					cwd,
					agentDir,
					modelRegistry: registry,
					model: faux.getModel(),
					thinking: "off",
					transcriptDir: folder,
				});
			}
			expect(statSync(own).mode & 0o777).toBe(0o700);
			expect(statSync(shared).mode & 0o777).toBe(0o755);
		},
	);

	it("writes no file and returns no path without transcriptDir", async () => {
		const { faux, registry } = await launcher();
		faux.setResponses([fauxAssistantMessage("done")]);
		const result = await runProfile({
			profile: PROFILES.scout,
			prompt: "x",
			cwd,
			agentDir,
			modelRegistry: registry,
			model: faux.getModel(),
			thinking: "off",
		});
		expect(result.transcriptPath).toBeUndefined();
		expect(existsSync(join(agentDir, "subagents"))).toBe(false);
	});

	it("runs in memory and returns no path when transcriptDir cannot be written", async () => {
		const { faux, registry } = await launcher();
		faux.setResponses([fauxAssistantMessage("done")]);
		const blocker = join(home, "blocker");
		writeFileSync(blocker, "not a folder");
		const result = await runProfile({
			profile: PROFILES.scout,
			prompt: "x",
			cwd,
			agentDir,
			modelRegistry: registry,
			model: faux.getModel(),
			thinking: "off",
			transcriptDir: join(blocker, "sub"),
		});
		expect(result.stopReason).toBe("stop");
		expect(result.transcriptPath).toBeUndefined();
	});

	it("an abort before the prompt leaves no file and no path", async () => {
		const { faux, registry } = await launcher();
		faux.setResponses([fauxAssistantMessage("late")]);
		const controller = new AbortController();
		controller.abort();
		const dir = transcriptDir(agentDir, "parent-abort");
		const result = await runProfile({
			profile: PROFILES.scout,
			prompt: "x",
			cwd,
			agentDir,
			modelRegistry: registry,
			model: faux.getModel(),
			thinking: "off",
			signal: controller.signal,
			transcriptDir: dir,
		});
		expect(result.stopReason).toBe("aborted");
		expect(result.transcriptPath).toBeUndefined();
		expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([]);
	});
});
