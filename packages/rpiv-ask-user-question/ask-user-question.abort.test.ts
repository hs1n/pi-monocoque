import { createMockCtx, createMockPi } from "@hs1n/rpiv-test-utils";
import { describe, expect, it, vi } from "vitest";
import { registerAskUserQuestionTool } from "./ask-user-question.js";

const PARAMS = {
	questions: [
		{
			question: "Ship it?\nMore detail",
			header: "Ship",
			options: [
				{ label: "Yes", description: "now" },
				{ label: "No", description: "later" },
			],
		},
	],
};

function register() {
	const { pi, captured } = createMockPi();
	registerAskUserQuestionTool(pi);
	return captured.tools.get("ask_user_question")!;
}

/** A host dialog that closes only when its signal aborts, as Pi's RPC dialogs do. */
const dialogUntilAbort = vi.fn(
	(_title: string, _options?: unknown, opts?: { signal?: AbortSignal }) =>
		new Promise<string | undefined>((resolve) => {
			opts?.signal?.addEventListener("abort", () => resolve(undefined), { once: true });
		}),
);

describe("ask_user_question — an aborted run", () => {
	it("closes the RPC host's dialog and returns a cancel", async () => {
		const tool = register();
		const controller = new AbortController();
		const ctx = createMockCtx({
			hasUI: true,
			mode: "rpc",
			ui: { select: dialogUntilAbort as never, input: dialogUntilAbort as never } as never,
		});
		const pending = tool.execute?.("tc", PARAMS as never, controller.signal, undefined as never, ctx as never);
		await new Promise((resolve) => setTimeout(resolve, 5));
		controller.abort();
		const result = await pending;
		expect(dialogUntilAbort.mock.calls[0]?.[2]).toEqual({ signal: controller.signal });
		expect(result?.details).toMatchObject({ cancelled: true });
	});

	it("resolves the TUI questionnaire as cancelled", async () => {
		const tool = register();
		const controller = new AbortController();
		let options: unknown;
		const custom = vi.fn(
			(factory: (...args: unknown[]) => unknown, opts: unknown) =>
				new Promise((resolve) => {
					options = opts;
					// Pi calls the factory at mount; this stub never renders, so done comes only from the abort.
					factory({ terminal: { rows: 40, columns: 100 }, requestRender() {} }, {}, {}, resolve);
				}),
		);
		const ctx = createMockCtx({ hasUI: true, ui: { custom } as never });
		const pending = tool.execute?.("tc", PARAMS as never, controller.signal, undefined as never, ctx as never);
		await vi.waitFor(() => expect(custom).toHaveBeenCalled());
		controller.abort();
		const result = await pending;
		expect(result?.details).toMatchObject({ cancelled: true });
		expect(options).toMatchObject({ blocked: { kind: "question", message: "Ship it?" } });
	});
});
