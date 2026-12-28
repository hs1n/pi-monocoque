import {
	buildSessionEntries,
	createMockCtx as createBaseCtx,
	createMockPi,
	makeAssistantMessage,
	makeUserMessage,
} from "@hs1n/rpiv-test-utils";
import { Value } from "typebox/value";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@earendil-works/pi-ai", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@earendil-works/pi-ai")>();
	return {
		...actual,
		getSupportedThinkingLevels: vi.fn(() => ["off", "minimal", "low", "medium", "high"]),
	};
});

vi.mock("@earendil-works/pi-coding-agent", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@earendil-works/pi-coding-agent")>();
	return {
		...actual,
		buildSessionContext: vi.fn(),
		convertToLlm: vi.fn(actual.convertToLlm),
	};
});

import { buildSessionContext, convertToLlm } from "@earendil-works/pi-coding-agent";
import { EXECUTOR_PROMPT_HEADER, registerAdvisorTool, setAdvisorModel } from "./advisor/index.js";

/** The host runtime's completeSimple. Every mock ctx carries it in the runtime slot. */
const completeSimple = vi.fn();

/** A mock ctx whose modelRegistry holds a runtime facade, as on every Pi >= 1.8.0
 *  host. The slot is non-enumerable and
 *  configurable, so a test can put its own runtime in its place. */
function createMockCtx(opts?: Parameters<typeof createBaseCtx>[0]): ReturnType<typeof createBaseCtx> {
	const ctx = createBaseCtx(opts);
	Object.defineProperty(ctx.modelRegistry, "runtime", { value: { completeSimple }, configurable: true });
	return ctx;
}

function resp(input: { text?: string; stopReason?: "stop" | "aborted" | "error" | "toolUse"; errorMessage?: string }) {
	return {
		role: "assistant",
		content: input.text ? [{ type: "text", text: input.text }] : [],
		timestamp: Date.now(),
		stopReason: input.stopReason ?? "stop",
		errorMessage: input.errorMessage,
	};
}

beforeEach(() => {
	vi.mocked(completeSimple).mockReset();
	vi.mocked(buildSessionContext).mockImplementation(
		(entries) =>
			({
				messages: ((entries ?? []) as { type?: string; message?: unknown }[])
					.filter((e) => e?.type === "message")
					.map((e) => (e as { message: unknown }).message),
				thinkingLevel: "off",
				model: null,
			}) as ReturnType<typeof buildSessionContext>,
	);
});

describe("executeAdvisor — 4 StopReason branches", () => {
	it("happy path returns advisor text", async () => {
		setAdvisorModel({ provider: "a", id: "m" } as never);
		vi.mocked(completeSimple).mockResolvedValueOnce(resp({ text: "advice" }) as never);
		const { pi, captured } = createMockPi();
		registerAdvisorTool(pi);
		const ctx = createMockCtx({
			branch: buildSessionEntries([makeUserMessage("q"), makeAssistantMessage({ text: "a" })]),
		});
		const r = await captured.tools.get("advisor")?.execute?.("tc", {}, undefined as never, undefined as never, ctx);
		expect(r?.content[0]).toMatchObject({ type: "text", text: "advice" });
		expect(r?.details).toMatchObject({ advisorModel: "a:m" });
		expect(Value.Check(captured.tools.get("advisor")!.outputSchema!, r?.structuredContent)).toBe(true);
		expect(r?.structuredContent).toMatchObject({ advisorModel: "a:m" });
		// R6.4 guard: a non-empty first attempt does NOT retry.
		expect(completeSimple).toHaveBeenCalledTimes(1);
	});

	it("uses Pi's auth-aware runtime completion when the host exposes it", async () => {
		setAdvisorModel({ provider: "a", id: "m" } as never);
		const { pi, captured } = createMockPi();
		registerAdvisorTool(pi);
		const ctx = createMockCtx();
		const runtime = {
			completeSimple: vi.fn(function (this: unknown, ..._args: unknown[]) {
				expect(this).toBe(runtime);
				return Promise.resolve(resp({ text: "runtime advice" }));
			}),
		};
		// Pi keeps ModelRuntime behind ModelRegistry's runtime-private slot. Keep
		// this test non-enumerable to mirror that host shape.
		Object.defineProperty(ctx.modelRegistry, "runtime", { value: runtime });

		const r = await captured.tools.get("advisor")?.execute?.("tc", {}, undefined as never, undefined as never, ctx);
		expect(r?.content[0]).toMatchObject({ type: "text", text: "runtime advice" });
		expect(runtime.completeSimple).toHaveBeenCalledTimes(1);
		expect(completeSimple).not.toHaveBeenCalled();
		const options = runtime.completeSimple.mock.calls[0]?.[2] as Record<string, unknown> | undefined;
		expect(options).toHaveProperty("signal", undefined);
		// OpenCode rejects a call without a session id. It must not be the executor's own id.
		expect(options).toHaveProperty("sessionId", "test-session-advisor");
		expect(options).toHaveProperty("reasoning", undefined);
		expect(options).not.toHaveProperty("apiKey");
		expect(options).not.toHaveProperty("headers");
	});

	it("uses compacted session context instead of raw branch messages", async () => {
		setAdvisorModel({ provider: "a", id: "m" } as never);
		vi.mocked(completeSimple).mockResolvedValueOnce(resp({ text: "advice" }) as never);
		vi.mocked(buildSessionContext).mockReturnValueOnce({
			messages: [
				{
					role: "compactionSummary",
					summary: "COMPACTED SUMMARY OF EARLIER WORK",
					tokensBefore: 12345,
					timestamp: Date.now(),
				},
				makeUserMessage("kept user message"),
				makeAssistantMessage({ text: "post-compaction assistant" }),
			],
			thinkingLevel: "off",
			model: null,
		} as ReturnType<typeof buildSessionContext>);
		const { pi, captured } = createMockPi();
		registerAdvisorTool(pi);
		const ctx = createMockCtx({
			branch: buildSessionEntries([
				makeUserMessage("OLD RAW PRE-COMPACTION DETAIL"),
				makeAssistantMessage({ text: "old raw assistant detail" }),
			]),
		});

		await captured.tools.get("advisor")?.execute?.("tc", {}, undefined as never, undefined as never, ctx);

		const payload = vi.mocked(completeSimple).mock.calls[0]?.[1] as { messages?: unknown[] };
		const serialized = JSON.stringify(payload.messages);
		expect(serialized).toContain("COMPACTED SUMMARY OF EARLIER WORK");
		expect(serialized).toContain("kept user message");
		expect(serialized).toContain("post-compaction assistant");
		expect(serialized).not.toContain("OLD RAW PRE-COMPACTION DETAIL");
		expect(serialized).not.toContain("old raw assistant detail");
	});

	it("quotes inherited system messages as user context, without tool declarations", async () => {
		setAdvisorModel({ provider: "a", id: "m" } as never);
		vi.mocked(completeSimple).mockResolvedValueOnce(resp({ text: "advice" }) as never);
		const user = makeUserMessage("q");
		vi.mocked(convertToLlm).mockReturnValueOnce([
			{
				role: "system",
				content: "base",
				toolsAdded: [{ name: "read", description: "", parameters: {} }],
				timestamp: 1,
			},
			{ role: "system", content: "later", toolsRemoved: [{ name: "read" }], timestamp: 2 },
			user,
		] as never);
		const { pi, captured } = createMockPi();
		registerAdvisorTool(pi);

		await captured.tools.get("advisor")?.execute?.("tc", {}, undefined as never, undefined as never, createMockCtx());

		const quote = (text: string, timestamp: number) => ({
			role: "user",
			content: [{ type: "text", text: `${EXECUTOR_PROMPT_HEADER}\n\n${text}` }],
			timestamp,
		});
		expect(vi.mocked(completeSimple).mock.calls[0]?.[1]?.messages).toEqual([
			quote("base", 1),
			quote("later", 2),
			user,
		]);
	});

	it("aborted stopReason returns cancel envelope", async () => {
		setAdvisorModel({ provider: "a", id: "m" } as never);
		vi.mocked(completeSimple).mockResolvedValueOnce(resp({ stopReason: "aborted" }) as never);
		const { pi, captured } = createMockPi();
		registerAdvisorTool(pi);
		const ctx = createMockCtx();
		const r = await captured.tools.get("advisor")?.execute?.("tc", {}, undefined as never, undefined as never, ctx);
		expect(r?.details).toMatchObject({ stopReason: "aborted", error: "aborted" });
	});

	it("error stopReason returns wrapped errorMessage", async () => {
		setAdvisorModel({ provider: "a", id: "m" } as never);
		vi.mocked(completeSimple).mockResolvedValueOnce(resp({ stopReason: "error", errorMessage: "502" }) as never);
		const { pi, captured } = createMockPi();
		registerAdvisorTool(pi);
		const ctx = createMockCtx();
		const r = await captured.tools.get("advisor")?.execute?.("tc", {}, undefined as never, undefined as never, ctx);
		expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("502") });
		expect(r?.details).toMatchObject({ stopReason: "error", error: "502" });
		// R6.4 guard: an error stopReason short-circuits — NOT retried.
		expect(completeSimple).toHaveBeenCalledTimes(1);
	});

	it("empty-response retries once then surfaces ERR_EMPTY_RESPONSE envelope", async () => {
		setAdvisorModel({ provider: "a", id: "m" } as never);
		// Two consecutive empty resolutions — the second is what makes the retry
		// bounded and deterministic (without it the exhausted mock returns
		// `undefined` and the unit would throw into the catch arm).
		vi.mocked(completeSimple)
			.mockResolvedValueOnce(resp({ text: "   " }) as never)
			.mockResolvedValueOnce(resp({ text: "" }) as never);
		const { pi, captured } = createMockPi();
		registerAdvisorTool(pi);
		const ctx = createMockCtx();
		const r = await captured.tools.get("advisor")?.execute?.("tc", {}, undefined as never, undefined as never, ctx);
		expect(completeSimple).toHaveBeenCalledTimes(2);
		expect(r?.details).toMatchObject({ error: "empty response" });
	});

	it("retry succeeds when the second attempt returns advice", async () => {
		setAdvisorModel({ provider: "a", id: "m" } as never);
		vi.mocked(completeSimple)
			.mockResolvedValueOnce(resp({ text: "   " }) as never)
			.mockResolvedValueOnce(resp({ text: "recovered advice" }) as never);
		const { pi, captured } = createMockPi();
		registerAdvisorTool(pi);
		const ctx = createMockCtx();
		const r = await captured.tools.get("advisor")?.execute?.("tc", {}, undefined as never, undefined as never, ctx);
		expect(r?.content[0]).toMatchObject({ type: "text", text: "recovered advice" });
		expect(completeSimple).toHaveBeenCalledTimes(2);
	});

	it("retries once on the runtime facade path too", async () => {
		setAdvisorModel({ provider: "a", id: "m" } as never);
		const { pi, captured } = createMockPi();
		registerAdvisorTool(pi);
		const ctx = createMockCtx();
		// resolveSideCall() returns runtime.completeSimple.bind(runtime), so the
		// two mockReturnValueOnce resolutions are consumed by the bound method.
		const runtime = {
			completeSimple: vi
				.fn()
				.mockResolvedValueOnce(resp({ text: "" }) as never)
				.mockResolvedValueOnce(resp({ text: "runtime recovered" }) as never),
		};
		// Pi keeps ModelRuntime behind ModelRegistry's runtime-private slot. Keep
		// this test non-enumerable to mirror that host shape.
		Object.defineProperty(ctx.modelRegistry, "runtime", { value: runtime });

		const r = await captured.tools.get("advisor")?.execute?.("tc", {}, undefined as never, undefined as never, ctx);
		expect(r?.content[0]).toMatchObject({ type: "text", text: "runtime recovered" });
		expect(runtime.completeSimple).toHaveBeenCalledTimes(2);
		expect(completeSimple).not.toHaveBeenCalled();
	});

	it("thrown error is caught and wrapped in details.error", async () => {
		setAdvisorModel({ provider: "a", id: "m" } as never);
		vi.mocked(completeSimple).mockRejectedValueOnce(new Error("boom"));
		const { pi, captured } = createMockPi();
		registerAdvisorTool(pi);
		const ctx = createMockCtx();
		const r = await captured.tools.get("advisor")?.execute?.("tc", {}, undefined as never, undefined as never, ctx);
		expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("boom") });
		expect(r?.details).toMatchObject({ error: "boom" });
	});
});

describe("executeAdvisor — auth envelopes", () => {
	it("returns no-model envelope when advisor is not configured", async () => {
		const { pi, captured } = createMockPi();
		registerAdvisorTool(pi);
		const ctx = createMockCtx();
		const r = await captured.tools.get("advisor")?.execute?.("tc", {}, undefined as never, undefined as never, ctx);
		expect(r?.details).toMatchObject({ error: "no advisor model selected" });
	});

	it("wraps misconfigured auth into details.error", async () => {
		setAdvisorModel({ provider: "a", id: "m" } as never);
		const { pi, captured } = createMockPi();
		registerAdvisorTool(pi);
		const ctx = createMockCtx();
		(ctx.modelRegistry.getApiKeyAndHeaders as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
			ok: false,
			error: "bad config",
		});
		const r = await captured.tools.get("advisor")?.execute?.("tc", {}, undefined as never, undefined as never, ctx);
		expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("bad config") });
		expect(r?.details).toMatchObject({ error: "bad config", advisorModel: "a:m" });
	});

	it("returns the no-runtime envelope when the host has no runtime facade", async () => {
		setAdvisorModel({ provider: "a", id: "m" } as never);
		const { pi, captured } = createMockPi();
		registerAdvisorTool(pi);
		const ctx = createBaseCtx();
		const r = await captured.tools.get("advisor")?.execute?.("tc", {}, undefined as never, undefined as never, ctx);
		expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("Pi 1.8.0 or newer") });
		expect(r?.details).toMatchObject({ error: "host has no model runtime facade", advisorModel: "a:m" });
		expect(completeSimple).not.toHaveBeenCalled();
	});

	it("proceeds via the runtime facade when OAuth auth resolves ok without an apiKey", async () => {
		setAdvisorModel({ provider: "a", id: "m" } as never);
		const { pi, captured } = createMockPi();
		registerAdvisorTool(pi);
		const ctx = createMockCtx();
		// OAuth-backed providers (e.g. kimi-coding) resolve ok with no literal key;
		// credentials are applied inside Pi's runtime facade.
		(ctx.modelRegistry.getApiKeyAndHeaders as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
			ok: true,
		});
		const runtime = {
			completeSimple: vi.fn((..._args: unknown[]) => Promise.resolve(resp({ text: "oauth advice" }))),
		};
		Object.defineProperty(ctx.modelRegistry, "runtime", { value: runtime });

		const r = await captured.tools.get("advisor")?.execute?.("tc", {}, undefined as never, undefined as never, ctx);
		expect(r?.content[0]).toMatchObject({ type: "text", text: "oauth advice" });
		expect(completeSimple).not.toHaveBeenCalled();
		const options = runtime.completeSimple.mock.calls[0]?.[2] as Record<string, unknown> | undefined;
		expect(options).not.toHaveProperty("apiKey");
		expect(options).not.toHaveProperty("headers");
	});
});

describe("executeAdvisor — usage reporting", () => {
	const usage = {
		input: 10,
		output: 4,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 14,
		cost: { input: 0.1, output: 0.2, cacheRead: 0, cacheWrite: 0, total: 0.3 },
	};
	const withUsage = (text: string) => ({
		...resp({ text }),
		usage,
		provider: "a",
		model: "m",
		responseModel: "m-2026",
	});

	it("records the side call's usage in the parent session", async () => {
		setAdvisorModel({ provider: "a", id: "m" } as never);
		vi.mocked(completeSimple).mockResolvedValueOnce(withUsage("advice") as never);
		const { pi, captured } = createMockPi();
		registerAdvisorTool(pi);
		const ctx = createMockCtx({
			branch: buildSessionEntries([makeUserMessage("q"), makeAssistantMessage({ text: "a" })]),
		});
		await captured.tools.get("advisor")?.execute?.("tc", {}, undefined as never, undefined as never, ctx);
		expect(captured.usage).toEqual([{ kind: "advisor", provider: "a", model: "m-2026", usage, note: "a:m" }]);
	});

	it("records the empty first attempt and the retry as two usage records", async () => {
		setAdvisorModel({ provider: "a", id: "m" } as never);
		vi.mocked(completeSimple)
			.mockResolvedValueOnce(withUsage("") as never)
			.mockResolvedValueOnce(withUsage("advice") as never);
		const { pi, captured } = createMockPi();
		registerAdvisorTool(pi);
		const ctx = createMockCtx();
		await captured.tools.get("advisor")?.execute?.("tc", {}, undefined as never, undefined as never, ctx);
		expect(completeSimple).toHaveBeenCalledTimes(2);
		expect(captured.usage).toHaveLength(2);
	});
});
