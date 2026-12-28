import { createMockCtx, createMockPi } from "@hs1n/rpiv-test-utils";
import { describe, expect, it, vi } from "vitest";
import { registerAskUserQuestionTool } from "./ask-user-question.js";
import { ASK_USER_ANSWER_EVENT } from "./events.js";
import { externalAnswerResult } from "./tool/external-answer.js";
import type { QuestionParams } from "./tool/types.js";

const PARAMS: QuestionParams = {
	questions: [
		{
			question: "Which store?",
			header: "Store",
			options: [
				{ label: "SQLite", description: "local", preview: "```sql\nselect 1;\n```" },
				{ label: "Postgres", description: "server" },
			],
		},
		{
			question: "Which checks?",
			header: "Checks",
			multiSelect: true,
			options: [
				{ label: "Lint", description: "biome" },
				{ label: "Types", description: "tsc" },
			],
		},
	],
};

/** A tool whose pi has a working event bus, and a TUI dialog that never answers by itself. */
function setup() {
	const { pi, captured } = createMockPi();
	const handlers = new Map<string, Array<(data: unknown) => void>>();
	Object.assign(pi, {
		events: {
			emit: (channel: string, data: unknown) => {
				for (const h of handlers.get(channel) ?? []) h(data);
			},
			on: (channel: string, h: (data: unknown) => void) => {
				handlers.set(channel, [...(handlers.get(channel) ?? []), h]);
				return () =>
					handlers.set(
						channel,
						(handlers.get(channel) ?? []).filter((x) => x !== h),
					);
			},
		},
	});
	registerAskUserQuestionTool(pi);
	const custom = vi.fn(
		(factory: (...args: unknown[]) => unknown) =>
			new Promise((resolve) => {
				factory({ terminal: { rows: 40, columns: 100 }, requestRender() {} }, {}, {}, resolve);
			}),
	);
	const ctx = createMockCtx({ hasUI: true, ui: { custom } as never });
	const listeners = () => handlers.get(ASK_USER_ANSWER_EVENT)?.length ?? 0;
	const tool = captured.tools.get("ask_user_question")!;
	return { pi, tool, custom, ctx, listeners };
}

describe("externalAnswerResult", () => {
	it("picks options by label, takes other text as custom, and needs every question", () => {
		const r = externalAnswerResult(
			{
				toolCallId: "tc",
				answers: [
					{ questionIndex: 0, answer: "SQLite" },
					{ questionIndex: 1, answer: "Lint and a smoke test" },
				],
				via: "the user's desk\n(/desk)",
			},
			"tc",
			PARAMS,
		);
		expect(r).toEqual({
			cancelled: false,
			answeredVia: "the user's desk (/desk)",
			answers: [
				{
					questionIndex: 0,
					question: "Which store?",
					kind: "option",
					answer: "SQLite",
					preview: "```sql\nselect 1;\n```",
				},
				{
					questionIndex: 1,
					question: "Which checks?",
					kind: "multi",
					answer: "Lint and a smoke test",
					selected: [],
				},
			],
		});
		const ok = {
			toolCallId: "tc",
			answers: [
				{ questionIndex: 0, answer: "x" },
				{ questionIndex: 1, answer: "Types" },
			],
		};
		expect(externalAnswerResult(ok, "tc", PARAMS)?.answers[1]).toMatchObject({ kind: "multi", selected: ["Types"] });
		expect(externalAnswerResult(ok, "other", PARAMS)).toBeUndefined();
		expect(externalAnswerResult({ ...ok, answers: ok.answers.slice(0, 1) }, "tc", PARAMS)).toBeUndefined();
		expect(externalAnswerResult({ ...ok, answers: [ok.answers[0], ok.answers[0]] }, "tc", PARAMS)).toBeUndefined();
		expect(
			externalAnswerResult({ ...ok, answers: [ok.answers[0], { questionIndex: 1, answer: " " }] }, "tc", PARAMS),
		).toBeUndefined();
		expect(externalAnswerResult("nope", "tc", PARAMS)).toBeUndefined();
	});
});

describe("ask_user_question — answered by another extension", () => {
	it("closes the open dialog with the answers, says where they came from, and stops listening", async () => {
		const { pi, tool, custom, ctx, listeners } = setup();
		const taken: unknown[] = [];
		pi.events.on("rpiv:ask-user:answered", (data) => taken.push(data));
		const pending = tool.execute?.("tc", PARAMS as never, undefined, undefined as never, ctx as never);
		await vi.waitFor(() => expect(custom).toHaveBeenCalled());
		expect(listeners()).toBe(1);
		// Not for this call, and not complete: ignored.
		pi.events.emit(ASK_USER_ANSWER_EVENT, { toolCallId: "other", answers: [] });
		pi.events.emit(ASK_USER_ANSWER_EVENT, { toolCallId: "tc", answers: [{ questionIndex: 0, answer: "SQLite" }] });
		pi.events.emit(ASK_USER_ANSWER_EVENT, {
			toolCallId: "tc",
			answers: [
				{ questionIndex: 0, answer: "Postgres" },
				{ questionIndex: 1, answer: "Lint" },
			],
			via: "the user's desk (/desk)",
		});
		const result = await pending;
		expect(result?.details).toMatchObject({ cancelled: false, answeredVia: "the user's desk (/desk)" });
		expect(result?.content[0]).toHaveProperty(
			"text",
			'User has answered your questions: "Which store?"="Postgres". "Which checks?"="Lint". answered via the user\'s desk (/desk), not in this dialog. Before an irreversible or destructive step that rests on these answers, confirm it with the user in this session. You can now continue with the user\'s answers in mind.',
		);
		expect(taken).toEqual([{ toolCallId: "tc" }]);
		expect(listeners()).toBe(0);
	});

	it("does not take an answer after the user answered in the dialog, and does not confirm it", async () => {
		const { pi, tool, ctx } = setup();
		let finish: ((result: unknown) => void) | undefined;
		const custom = vi.fn(
			(factory: (...args: unknown[]) => unknown) =>
				new Promise((resolve) => {
					factory({ terminal: { rows: 40, columns: 100 }, requestRender() {} }, {}, {}, resolve);
					finish = resolve;
				}),
		);
		Object.assign(ctx.ui, { custom });
		const taken: unknown[] = [];
		pi.events.on("rpiv:ask-user:answered", (data) => taken.push(data));
		const pending = tool.execute?.("tc", PARAMS as never, undefined, undefined as never, ctx as never);
		await vi.waitFor(() => expect(finish).toBeDefined());
		finish?.({ answers: [], cancelled: true });
		const result = await pending;
		pi.events.emit(ASK_USER_ANSWER_EVENT, {
			toolCallId: "tc",
			answers: [
				{ questionIndex: 0, answer: "Postgres" },
				{ questionIndex: 1, answer: "Lint" },
			],
		});
		expect(result?.details).toMatchObject({ cancelled: true });
		expect(taken).toEqual([]);
	});

	it("confirms an answer that arrived before the dialog mounted only when the dialog closes with it", async () => {
		for (const abort of [true, false]) {
			const { pi, tool, ctx } = setup();
			let mountNow: (() => void) | undefined;
			const custom = vi.fn(
				(factory: (...args: unknown[]) => unknown) =>
					new Promise((resolve) => {
						mountNow = () =>
							factory({ terminal: { rows: 40, columns: 100 }, requestRender() {} }, {}, {}, resolve);
					}),
			);
			Object.assign(ctx.ui, { custom });
			const taken: unknown[] = [];
			pi.events.on("rpiv:ask-user:answered", (data) => taken.push(data));
			const controller = new AbortController();
			const pending = tool.execute?.("tc", PARAMS as never, controller.signal, undefined as never, ctx as never);
			await vi.waitFor(() => expect(mountNow).toBeDefined());
			pi.events.emit(ASK_USER_ANSWER_EVENT, {
				toolCallId: "tc",
				answers: [
					{ questionIndex: 0, answer: "Postgres" },
					{ questionIndex: 1, answer: "Lint" },
				],
			});
			expect(taken).toEqual([]); // Not yet: nothing has closed with it.
			if (abort) controller.abort();
			mountNow?.();
			const result = await pending;
			expect(result?.details).toMatchObject({ cancelled: abort });
			expect(taken).toEqual(abort ? [] : [{ toolCallId: "tc" }]);
		}
	});
});
