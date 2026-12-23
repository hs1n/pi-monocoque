import type { Theme } from "@earendil-works/pi-coding-agent";
import { createMockPi, makeTheme } from "@hs1n/rpiv-test-utils";
import { describe, expect, it } from "vitest";
import { ASK_USER_QUESTION_TOOL_NAME, registerAskUserQuestionTool } from "./ask-user-question.js";
import type { QuestionnaireResult } from "./tool/types.js";

const theme = makeTheme() as unknown as Theme;

function setup() {
	const { pi, captured } = createMockPi();
	registerAskUserQuestionTool(pi);
	const tool = captured.tools.get(ASK_USER_QUESTION_TOOL_NAME);
	if (!tool) throw new Error("tool not registered");
	return tool;
}

function textOf(node: unknown): string {
	return (node as unknown as { text: string }).text;
}

const BASE_RESULT: QuestionnaireResult = {
	answers: [],
	cancelled: false,
};

describe("ask_user_question renderCall", () => {
	it("shows the label and the first question", () => {
		const tool = setup();
		const node = tool.renderCall?.(
			{ questions: [{ question: "Which?", header: "Pick", options: [{ label: "A" }, { label: "B" }] }] } as never,
			theme,
			undefined as never,
		);
		const text = textOf(node);
		expect(text).toContain("AskUser");
		expect(text).toContain("Which?");
	});
});

describe("ask_user_question renderResult", () => {
	it("shows an error line for an error result", () => {
		const tool = setup();
		const node = tool.renderResult?.(
			{
				content: [{ type: "text", text: "Error: UI not available" }],
				details: { answers: [], cancelled: true, error: "no_ui" },
				isError: true,
			} as never,
			{} as never,
			theme,
			{ isError: true } as never,
		);
		const text = textOf(node);
		expect(text).toContain("✗");
		expect(text).toContain("Error: UI not available");
	});

	it("shows Declined for a user cancel", () => {
		const tool = setup();
		const node = tool.renderResult?.(
			{
				content: [{ type: "text", text: "User declined to answer questions" }],
				details: { ...BASE_RESULT, cancelled: true },
			} as never,
			{} as never,
			theme,
			undefined as never,
		);
		expect(textOf(node)).toContain("Declined");
	});

	it("shows the answer count and an expanded preview", () => {
		const tool = setup();
		const result = {
			content: [{ type: "text", text: 'User has answered your questions: "Which?"="A".' }],
			details: {
				answers: [{ questionIndex: 0, question: "Which?", kind: "option", answer: "A" }],
				cancelled: false,
			},
		};
		const collapsed = tool.renderResult?.(result as never, { expanded: false } as never, theme, undefined as never);
		expect(textOf(collapsed)).toContain("1 answer");
		const expanded = tool.renderResult?.(result as never, { expanded: true } as never, theme, undefined as never);
		expect(textOf(expanded)).toContain("User has answered your questions");
	});
});
