/**
 * A guard whose inline factory throws must fail closed: runProfile rejects
 * instead of starting a child with no guard.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxProvider } from "@earendil-works/pi-ai";
import { type ModelRegistry, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./bash-guard.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./bash-guard.js")>();
	return {
		...actual,
		readOnlyBashGuard: () => ({
			name: actual.BASH_GUARD_EXTENSION_NAME,
			hidden: true,
			factory: () => {
				throw new Error("bash guard exploded");
			},
		}),
	};
});

vi.mock("./worker-guard.js", () => ({
	WORKER_GUARD_EXTENSION_NAME: "mono-subagent-worker-guard",
	workerGuard: () => ({
		name: "mono-subagent-worker-guard",
		hidden: true,
		factory: () => {
			throw new Error("worker guard exploded");
		},
	}),
}));

import { PROFILES } from "./profiles.js";
import { runProfile } from "./runner.js";

let agentDir: string;
let cwd: string;
let prevOffline: string | undefined;

beforeEach(() => {
	const home = mkdtempSync(join(tmpdir(), "mono-subagent-guard-"));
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
	rmSync(join(agentDir, ".."), { recursive: true, force: true });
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

describe("runProfile guard load", () => {
	it.each(["scout", "reviewer"] as const)("fails closed when the %s bash guard fails to load", async (profileName) => {
		const { faux, registry } = await launcher();
		await expect(
			runProfile({
				profile: PROFILES[profileName],
				prompt: "x",
				cwd,
				agentDir,
				modelRegistry: registry,
				model: faux.getModel(),
				thinking: undefined,
			}),
		).rejects.toThrow(new RegExp(`the ${profileName} bash guard did not load.*bash guard exploded`));
	});

	it("fails closed when the worker guard fails to load", async () => {
		const { faux, registry } = await launcher();
		await expect(
			runProfile({
				profile: PROFILES.worker,
				prompt: "x",
				cwd,
				agentDir,
				modelRegistry: registry,
				model: faux.getModel(),
				thinking: undefined,
			}),
		).rejects.toThrow(/worker guard did not load.*worker guard exploded/);
	});

	it("does not require the worker guard when workerGuard is false", async () => {
		const { faux, registry } = await launcher();
		faux.setResponses([]);
		const result = await runProfile({
			profile: PROFILES.worker,
			prompt: "x",
			cwd,
			agentDir,
			modelRegistry: registry,
			model: faux.getModel(),
			thinking: undefined,
			workerGuard: false,
		});
		expect(result.stopReason).not.toBe("stop");
	});
});
