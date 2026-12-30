/**
 * The contract between the desk and `ask_user_question`. The desk keeps its own
 * copy of the channel names (an extension does not import another at load
 * time), so this test compares that copy with the emitter's public `./events`
 * module. A test may import it: Pi does not load test files.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { openDesk } from "@hs1n/mono-desk-store";
import {
	ASK_USER_ANSWER_EVENT,
	ASK_USER_ANSWERED_EVENT,
	ASK_USER_PROMPT_EVENT,
	type AskUserAnswerEventPayload,
	type AskUserAnsweredEventPayload,
	type AskUserPromptEventPayload,
} from "@hs1n/rpiv-ask-user-question/events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	ASK_USER_ANSWER_CHANNEL,
	ASK_USER_ANSWERED_CHANNEL,
	ASK_USER_PROMPT_CHANNEL,
	DIALOG_VIA,
	dialogQuestions,
} from "./dialog.js";
import { answerDialogs, copyDialog, newDialogState, noteTaken } from "./dialog-watch.js";

const PROMPT: AskUserPromptEventPayload = {
	toolCallId: "q1",
	answerable: true,
	questions: [
		{
			question: "Which store?",
			header: "Store",
			multiSelect: false,
			options: [
				{ label: "SQLite", description: "local file", hasPreview: false },
				{ label: "Postgres", description: "a server", hasPreview: true },
			],
		},
		{ question: "Which checks?", header: "Checks", multiSelect: true, options: [] },
	],
};

let dir: string;
let path: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "mono-desk-contract-"));
	path = join(dir, "desk.db");
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

describe("the ask_user_question event contract", () => {
	it("uses the channel names that ask_user_question emits and listens on", () => {
		expect(ASK_USER_PROMPT_CHANNEL).toBe(ASK_USER_PROMPT_EVENT);
		expect(ASK_USER_ANSWER_CHANNEL).toBe(ASK_USER_ANSWER_EVENT);
		expect(ASK_USER_ANSWERED_CHANNEL).toBe(ASK_USER_ANSWERED_EVENT);
	});

	it("reads the questions of a prompt payload as the emitter types it", () => {
		expect(dialogQuestions(PROMPT)).toEqual([
			{
				question: "Which store?",
				options: [
					{ label: "SQLite", description: "local file" },
					{ label: "Postgres", description: "a server" },
				],
				multiSelect: false,
			},
			{ question: "Which checks?", options: [], multiSelect: true },
		]);
	});

	it("sends an answer payload with only the fields the emitter types, and takes its confirmation", async () => {
		const desk = await openDesk({ path });
		const s = newDialogState("pi:s1");
		const host = { warn: vi.fn(), changed: vi.fn() };
		copyDialog(desk, s, "q1", PROMPT, host);
		const [first, second] = desk.listDialogDecisions("pi:s1", "q1");
		if (!first || !second) throw new Error("the dialog was not copied");
		desk.answerDecision(first.id, "Postgres", "user");
		desk.answerDecision(second.id, "Lint", "user");
		const emit = vi.fn();
		answerDialogs({ events: { emit } } as unknown as ExtensionAPI, desk, s, new Date(), 0, host);

		expect(emit).toHaveBeenCalledTimes(1);
		const [channel, payload] = emit.mock.calls[0] as [string, AskUserAnswerEventPayload];
		expect(channel).toBe(ASK_USER_ANSWER_EVENT);
		// Typed: tsc fails when the emitter renames a field, at either level.
		const expected: AskUserAnswerEventPayload = {
			toolCallId: "q1",
			answers: [
				{ questionIndex: 0, answer: "Postgres" },
				{ questionIndex: 1, answer: "Lint" },
			],
			via: DIALOG_VIA,
		};
		expect(payload).toEqual(expected);

		const confirmation: AskUserAnsweredEventPayload = { toolCallId: "q1" };
		noteTaken(s, confirmation);
		answerDialogs({ events: { emit } } as unknown as ExtensionAPI, desk, s, new Date(), 0, host);
		expect(desk.getDecision(first.id).deliveredAt).toBeDefined();
		expect(host.warn).not.toHaveBeenCalled();
		desk.close();
	});
});
