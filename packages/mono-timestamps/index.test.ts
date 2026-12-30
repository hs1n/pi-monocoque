import { describe, expect, test, vi } from "vitest";
import extension from "./index.js";

type Handler = (event: any, ctx: any) => unknown;
type Transformer = (markdown: string, context: any) => string;

function createMockPi() {
	const handlers = new Map<string, Handler[]>();
	let transformer: Transformer | undefined;
	let transformerOptions: unknown;

	const api = {
		on(event: string, handler: Handler) {
			const list = handlers.get(event) ?? [];
			list.push(handler);
			handlers.set(event, list);
		},
		registerMarkdownTransformer(fn: Transformer, options: unknown) {
			transformer = fn;
			transformerOptions = options;
		},
	};

	return {
		api,
		handlers,
		get transformer(): Transformer {
			if (!transformer) throw new Error("transformer not registered");
			return transformer;
		},
		get transformerOptions() {
			return transformerOptions;
		},
		async emit(event: string, eventObject: unknown, ctx: unknown) {
			for (const handler of handlers.get(event) ?? []) await handler(eventObject, ctx);
		},
	};
}

describe("mono-timestamps", () => {
	test("registers only a user and assistant Markdown transformer", () => {
		const mock = createMockPi();
		extension(mock.api as any);

		expect(mock.transformerOptions).toEqual({ messageTypes: ["user", "assistant"] });
		expect([...mock.handlers.keys()]).toEqual([]);
	});

	test("prefixes persisted timestamps in local time and ignores invalid timestamps", () => {
		const mock = createMockPi();
		extension(mock.api as any);
		const timestamp = new Date(2026, 11, 3, 9, 5).toISOString();

		expect(mock.transformer("hello", { timestamp })).toBe("[09:05] hello");
		expect(mock.transformer("hello", { timestamp: undefined })).toBe("hello");
		expect(mock.transformer("hello", { timestamp: "not-a-date" })).toBe("hello");
	});

	test("labels only the first text block of a message, the same one on every render", () => {
		const mock = createMockPi();
		extension(mock.api as any);
		const timestamp = new Date(2026, 11, 3, 9, 5).toISOString();
		const render = () => [
			mock.transformer("before the tool", { timestamp, messageId: "m1" }),
			mock.transformer("after the tool", { timestamp, messageId: "m1" }),
		];

		expect(render()).toEqual(["[09:05] before the tool", "after the tool"]);
		expect(render()).toEqual(["[09:05] before the tool", "after the tool"]);
		expect(mock.transformer("next message", { timestamp, messageId: "m2" })).toBe("[09:05] next message");
	});

	test("keeps the label on a first block whose text changes with the width", () => {
		const mock = createMockPi();
		extension(mock.api as any);
		const timestamp = new Date(2026, 11, 3, 9, 5).toISOString();
		const at = (text: string, availableWidth: number) =>
			mock.transformer(text, { timestamp, messageId: "m1", availableWidth });

		expect([at("diagram", 120), at("after", 120)]).toEqual(["[09:05] diagram", "after"]);
		// Narrower: Pi's Mermaid step now gives source plus a note instead of the drawing.
		expect([at("source + note", 60), at("after", 60)]).toEqual(["[09:05] source + note", "after"]);
		expect([at("diagram", 120), at("after", 120)]).toEqual(["[09:05] diagram", "after"]);
	});

	test("does not start any timer or UI side effect from the factory", () => {
		vi.useFakeTimers();
		try {
			const mock = createMockPi();
			extension(mock.api as any);
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	test("remembers at most 2000 messages and forgets the oldest first", () => {
		const mock = createMockPi();
		extension(mock.api as any);
		const timestamp = new Date(2026, 11, 3, 9, 5).toISOString();
		const block = (text: string, messageId: string) =>
			mock.transformer(text, { timestamp, messageId, availableWidth: 80 });

		for (let i = 0; i <= 2000; i++) expect(block("first", `m${i}`)).toBe("[09:05] first");
		// m1 is still remembered: its second block gets no label.
		expect(block("second", "m1")).toBe("second");
		// m0 was dropped to make room: its next block counts as a first block again.
		expect(block("second", "m0")).toBe("[09:05] second");
	});
});
