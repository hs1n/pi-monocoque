/**
 * runRole against a REAL Pi child session — only the model is faux. Proves the
 * role shapes the request (tool allowlist, appended role prompt), that a tool
 * call runs inside the child, and that abort and model errors surface.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
	getCurrentSystemPrompt,
	getCurrentTools,
	normalizeContext,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { type ModelRegistry, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ROLES } from "./roles.js";
import { createLimiter, resolveModelKey, runRole, UnresolvedModelError } from "./runner.js";

let home: string;
let agentDir: string;
let cwd: string;
let prevOffline: string | undefined;

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "rpiv-subagent-"));
	agentDir = join(home, "agent");
	cwd = join(home, "cwd");
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(cwd, { recursive: true });
	writeFileSync(join(agentDir, "auth.json"), "{}");
	writeFileSync(join(cwd, "hello.txt"), "hi");
	prevOffline = process.env.PI_OFFLINE;
	process.env.PI_OFFLINE = "1";
});

afterEach(() => {
	if (prevOffline === undefined) delete process.env.PI_OFFLINE;
	else process.env.PI_OFFLINE = prevOffline;
	rmSync(home, { recursive: true, force: true });
});

/** A launcher registry facade the way Pi ≥ 0.80.8 hands it to extensions: a `runtime` slot. */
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

describe("runRole (real child session)", () => {
	it("check: sends only its tools and its role prompt, runs a tool, returns the final text", async () => {
		const { faux, registry } = await launcher();
		const requests: TranscriptContext[] = [];
		faux.setResponses([
			(context) => {
				requests.push(context);
				return fauxAssistantMessage(fauxToolCall("ls", { path: "." }), { stopReason: "toolUse" });
			},
			(context) => {
				requests.push(context);
				return fauxAssistantMessage("verdict: clean");
			},
		]);
		const started: string[] = [];
		const result = await runRole({
			role: ROLES.check,
			prompt: "verify hello.txt exists",
			cwd,
			agentDir,
			modelRegistry: registry,
			model: faux.getModel(),
			thinking: "off",
			onToolStart: (name) => started.push(name),
		});

		expect(result).toMatchObject({ text: "verdict: clean", stopReason: "stop", toolCalls: 1 });
		expect(started).toEqual(["ls"]);
		const request = normalizeContext(requests[0]).messages;
		expect(
			getCurrentTools(request)
				.map((t) => t.name)
				.sort(),
		).toEqual(["bash", "find", "grep", "ls", "read"]);
		expect(getCurrentSystemPrompt(request)).toContain("You are a CHECK subagent");
	});

	it("do: carries the write tools", async () => {
		const { faux, registry } = await launcher();
		const requests: TranscriptContext[] = [];
		faux.setResponses([
			(context) => {
				requests.push(context);
				return fauxAssistantMessage("done");
			},
		]);
		await runRole({
			role: ROLES.do,
			prompt: "x",
			cwd,
			agentDir,
			modelRegistry: registry,
			model: faux.getModel(),
			thinking: undefined,
		});
		const names = getCurrentTools(normalizeContext(requests[0]).messages).map((t) => t.name);
		expect(names).toEqual(expect.arrayContaining(["edit", "write"]));
		expect(names).not.toContain("Agent");
	});

	it("reports a model error as stopReason error", async () => {
		const { faux, registry } = await launcher();
		faux.setResponses([fauxAssistantMessage("", { stopReason: "error", errorMessage: "boom" })]);
		const result = await runRole({
			role: ROLES.plan,
			prompt: "x",
			cwd,
			agentDir,
			modelRegistry: registry,
			model: faux.getModel(),
			thinking: undefined,
		});
		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toBe("boom");
	});

	it("an already-aborted signal yields stopReason aborted", async () => {
		const { faux, registry } = await launcher();
		faux.setResponses([fauxAssistantMessage("late")]);
		const controller = new AbortController();
		controller.abort();
		const result = await runRole({
			role: ROLES.plan,
			prompt: "x",
			cwd,
			agentDir,
			modelRegistry: registry,
			model: faux.getModel(),
			thinking: undefined,
			signal: controller.signal,
		});
		expect(result.stopReason).toBe("aborted");
	});
});

describe("resolveModelKey", () => {
	it("returns undefined for no key and throws for an unknown one", async () => {
		const { registry, faux } = await launcher();
		expect(resolveModelKey(registry, undefined)).toBeUndefined();
		expect(resolveModelKey(registry, "faux/child")).toBe(faux.getModel("child"));
		expect(() => resolveModelKey(registry, "nope/x")).toThrow(UnresolvedModelError);
		expect(() => resolveModelKey(registry, "no-slash")).toThrow(UnresolvedModelError);
	});
});

describe("createLimiter", () => {
	it("never runs more than the limit at once", async () => {
		const limit = createLimiter(() => 2);
		let active = 0;
		let peak = 0;
		const task = () =>
			limit(async () => {
				active++;
				peak = Math.max(peak, active);
				await new Promise((r) => setTimeout(r, 5));
				active--;
			});
		await Promise.all([task(), task(), task(), task(), task()]);
		expect(peak).toBe(2);
	});
});
