import { describe, expect, it, vi } from "vitest";
import {
	fallbackTitle,
	generateSessionTitle,
	MAX_TITLE_LENGTH,
	parseTitle,
	saysLittle,
	TITLE_SYSTEM_PROMPT,
	titleRequest,
	truncateTitle,
} from "./title.js";

const model = { provider: "test", id: "m" } as never;

function response(text: string, overrides: Record<string, unknown> = {}) {
	return {
		role: "assistant",
		content: text === "" ? [] : [{ type: "text", text }],
		stopReason: "stop",
		provider: "test",
		model: "m",
		usage: { input: 10, output: 5, cost: { total: 0.001 } },
		...overrides,
	} as never;
}

describe("titleRequest and saysLittle", () => {
	it("quotes the prompt, asks for a name only, and adds the reply when given", () => {
		const request = titleRequest("修登入", "Fixed the login redirect.");
		expect(request).toContain("Do not answer or carry out the message");
		expect(request).toContain("<first_message>\n修登入\n</first_message>");
		expect(request).toContain("<assistant_reply_start>\nFixed the login redirect.\n</assistant_reply_start>");
		expect(titleRequest("x")).not.toContain("assistant_reply_start");
	});

	it("treats a prompt under eight units (a CJK character 1, a word 2) as saying little", () => {
		expect(saysLittle("繼續")).toBe(true);
		expect(saysLittle("look at this")).toBe(true);
		expect(saysLittle("fix the flaky login test")).toBe(false);
		expect(saysLittle("幫我修正登入問題還有測試")).toBe(false);
		expect(saysLittle("看一下這個 bug")).toBe(true);
		expect(saysLittle("statusline 的 tools/err 重複顯示改簡單")).toBe(false);
	});
});

describe("title parsing", () => {
	it("cleans a model title: quotes, prefixes, fences, emphasis and punctuation", () => {
		expect(parseTitle('"Fix login bug"')).toBe("Fix login bug");
		expect(parseTitle("Title: 修正登入流程。")).toBe("修正登入流程");
		expect(parseTitle("名稱：整理狀態列")).toBe("整理狀態列");
		expect(parseTitle('```\n"Refactor auth"\n```')).toBe("Refactor auth");
		expect(parseTitle("**Update README**")).toBe("Update README");
		expect(parseTitle("Session title:  Add memory tests!  ")).toBe("Add memory tests");
		expect(parseTitle("")).toBeUndefined();
		expect(parseTitle("```\n```")).toBeUndefined();
		expect(parseTitle("   ")).toBeUndefined();
	});

	it("uses the first non-empty line of the prompt as fallback", () => {
		expect(fallbackTitle("\n\n  幫我修正登入流程。\n更多細節")).toBe("幫我修正登入流程");
		expect(fallbackTitle("## Refactor auth\nrest")).toBe("## Refactor auth");
		expect(fallbackTitle("   ")).toBe("New session");
		expect(fallbackTitle(`"${"x".repeat(80)}"`)).toHaveLength(MAX_TITLE_LENGTH);
	});

	it("truncates long titles by character with an ellipsis", () => {
		expect(truncateTitle("短標題")).toBe("短標題");
		expect(truncateTitle("123456", 5)).toBe("1234…");
		expect(truncateTitle("甲乙丙丁戊", 4)).toBe("甲乙丙…");
	});
});

describe("generateSessionTitle", () => {
	it("asks the session model for a title and returns its usage report", async () => {
		const completeSimple = vi.fn(async () => response("Title: 修正登入流程。"));
		const signal = new AbortController().signal;
		const result = await generateSessionTitle({
			completeSimple,
			model,
			sessionId: "sess1-autoname",
			prompt: "幫我修正登入問題\n還有測試",
			signal,
		});

		expect(result).toMatchObject({
			ok: true,
			title: "修正登入流程",
			report: { provider: "test", model: "m", usage: { input: 10, output: 5 } },
		});
		expect(completeSimple).toHaveBeenCalledTimes(1);
		const [calledModel, context, options] = completeSimple.mock.calls[0] as unknown as [
			unknown,
			{ systemPrompt: string; messages: Array<{ content: string }>; tools: unknown[] },
			{ sessionId: string; maxTokens: number; signal: AbortSignal },
		];
		expect(calledModel).toBe(model);
		expect(context.systemPrompt).toBe(TITLE_SYSTEM_PROMPT);
		expect(context.messages[0].content).toBe(titleRequest("幫我修正登入問題\n還有測試"));
		expect(context.tools).toEqual([]);
		expect(options).toMatchObject({ sessionId: "sess1-autoname", maxTokens: 256 });
		expect(options.signal).toBe(signal);
	});

	it("caps the prompt and omits the signal option when none is passed", async () => {
		const completeSimple = vi.fn(async () => response("Short title"));
		const result = await generateSessionTitle({
			completeSimple,
			model,
			sessionId: "s",
			prompt: "x".repeat(5000),
		});

		expect(result.ok).toBe(true);
		const [, context, options] = completeSimple.mock.calls[0] as unknown as [
			unknown,
			{ messages: Array<{ content: string }> },
			Record<string, unknown>,
		];
		expect(context.messages[0].content).toBe(titleRequest("x".repeat(4000)));
		expect(options).toEqual({ sessionId: "s", maxTokens: 256 });
	});

	it("falls back to the first prompt line on error replies but keeps the usage report", async () => {
		const completeSimple = vi.fn(async () => response("", { stopReason: "error", errorMessage: "rate limited" }));
		const result = await generateSessionTitle({
			completeSimple,
			model,
			sessionId: "s",
			prompt: "Fix the parser\nmore",
		});

		expect(result).toMatchObject({
			ok: false,
			title: "Fix the parser",
			message: "rate limited",
			report: { provider: "test", model: "m" },
		});
	});

	it("reports aborted, unreadable and thrown calls with a fallback title", async () => {
		const aborted = await generateSessionTitle({
			completeSimple: vi.fn(async () => response("", { stopReason: "aborted" })),
			model,
			sessionId: "s",
			prompt: "Task one",
		});
		expect(aborted).toMatchObject({ ok: false, title: "Task one", message: "title call aborted" });

		const unreadable = await generateSessionTitle({
			completeSimple: vi.fn(async () => response("```\n```")),
			model,
			sessionId: "s",
			prompt: "Task two",
		});
		expect(unreadable).toMatchObject({ ok: false, title: "Task two" });
		expect(unreadable.message).toContain("unreadable title reply");

		const thrown = await generateSessionTitle({
			completeSimple: vi.fn(async () => {
				throw new Error("network down");
			}),
			model,
			sessionId: "s",
			prompt: "Task three",
		});
		expect(thrown).toEqual({ ok: false, title: "Task three", message: "network down" });
	});

	it("falls back when the response has no provider or model fields", async () => {
		const completeSimple = vi.fn(async () =>
			response("Good title", { provider: undefined, model: undefined, usage: undefined }),
		);
		const result = await generateSessionTitle({
			completeSimple,
			model,
			sessionId: "s",
			prompt: "Task",
		});
		expect(result).toMatchObject({ ok: true, title: "Good title", report: undefined });
	});
});
