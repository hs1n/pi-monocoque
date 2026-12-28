import { describe, expect, it } from "vitest";
import {
	checkEditInput,
	checkWriteInput,
	countLines,
	DEFAULT_LIMITS,
	editNewTexts,
	guardGuideline,
	longestRepeatedRun,
	writeContent,
} from "./guard.js";

const lines = (count: number, prefix = "line") => Array.from({ length: count }, (_, i) => `${prefix} ${i}`).join("\n");

describe("editNewTexts", () => {
	it("reads the normalized edits array", () => {
		expect(editNewTexts({ edits: [{ newText: "a" }, { newText: "b" }] })).toEqual(["a", "b"]);
	});

	it("ignores entries without a string newText", () => {
		expect(editNewTexts({ edits: [{ newText: "a" }, { oldText: "x" }, null] })).toEqual(["a"]);
	});

	it("reads a single edit object in edits", () => {
		expect(editNewTexts({ edits: { newText: "a" } })).toEqual(["a"]);
	});

	it("reads a JSON-encoded edits string", () => {
		expect(editNewTexts({ edits: JSON.stringify([{ newText: "a" }]) })).toEqual(["a"]);
	});

	it("keeps a malformed edits string as no replacement", () => {
		expect(editNewTexts({ edits: "not json" })).toEqual([]);
	});

	it("reads the legacy top-level newText shape", () => {
		expect(editNewTexts({ oldText: "x", newText: "a" })).toEqual(["a"]);
	});

	it.each([null, undefined, "text", 42, []])("returns [] for %j", (input) => {
		expect(editNewTexts(input)).toEqual([]);
	});
});

describe("writeContent", () => {
	it("returns the content string", () => {
		expect(writeContent({ content: "hello" })).toBe("hello");
	});

	it.each([null, {}, { content: 42 }, []])("returns undefined for %j", (input) => {
		expect(writeContent(input)).toBeUndefined();
	});
});

describe("countLines", () => {
	it("counts an empty string as zero lines", () => {
		expect(countLines("")).toBe(0);
	});

	it("counts a one-line string", () => {
		expect(countLines("one")).toBe(1);
	});

	it("counts each newline-separated line", () => {
		expect(countLines("one\ntwo\nthree")).toBe(3);
	});

	it("does not count a final newline as another line", () => {
		expect(countLines("one\ntwo\n")).toBe(2);
		expect(countLines("one\r\ntwo\r\n")).toBe(2);
		expect(countLines("\n")).toBe(1);
	});
});

describe("longestRepeatedRun", () => {
	it("returns the longest run when it reaches the threshold", () => {
		expect(longestRepeatedRun("same\nsame\nsame\nother", 3)).toEqual({ line: "same", count: 3 });
	});

	it("returns undefined below the threshold", () => {
		expect(longestRepeatedRun("same\nsame\nother", 3)).toBeUndefined();
	});

	it("ignores blank lines and treats them as a break", () => {
		expect(longestRepeatedRun("same\n\nsame\nsame", 3)).toBeUndefined();
	});

	it("ignores trailing whitespace and CR but not indentation", () => {
		expect(longestRepeatedRun("  same\n  same  \n  same\r", 3)).toEqual({ line: "same", count: 3 });
		const closers = Array.from({ length: 8 }, (_, depth) => `${"  ".repeat(7 - depth)}</div>`).join("\n");
		expect(longestRepeatedRun(closers, 3)).toBeUndefined();
	});

	it("returns the longest of several runs", () => {
		expect(longestRepeatedRun("a\na\na\nb\nb\nb\nb", 3)).toEqual({ line: "b", count: 4 });
	});

	it("is off for a threshold of one or less", () => {
		expect(longestRepeatedRun("a\na", 1)).toBeUndefined();
		expect(longestRepeatedRun("", 0)).toBeUndefined();
	});
});

describe("checkEditInput", () => {
	it("allows an edit under the line limit", () => {
		expect(checkEditInput({ edits: [{ newText: lines(3) }] }, { ...DEFAULT_LIMITS, maxEditLines: 3 })).toEqual({
			ok: true,
		});
	});

	it("blocks a replacement over the line limit and asks for smaller edits", () => {
		const verdict = checkEditInput({ edits: [{ newText: lines(4) }] }, { ...DEFAULT_LIMITS, maxEditLines: 3 });
		expect(verdict.ok).toBe(false);
		if (verdict.ok) return;
		expect(verdict.reason).toContain("4 lines");
		expect(verdict.reason).toContain("3-line limit");
		expect(verdict.reason).toContain("Split the change into smaller edit calls");
	});

	it("blocks when any replacement in the call is over the limit", () => {
		const verdict = checkEditInput(
			{ edits: [{ newText: "ok" }, { newText: lines(4) }] },
			{ ...DEFAULT_LIMITS, maxEditLines: 3 },
		);
		expect(verdict.ok).toBe(false);
	});

	it("blocks a repeated-line run and names a long line with an ellipsis", () => {
		const longLine = "x".repeat(80);
		const text = Array.from({ length: 3 }, () => longLine).join("\n");
		const verdict = checkEditInput({ edits: [{ newText: text }] }, { ...DEFAULT_LIMITS, maxRepeatedLines: 3 });
		expect(verdict.ok).toBe(false);
		if (verdict.ok) return;
		expect(verdict.reason).toContain("repeats 3 times in a row");
		expect(verdict.reason).toContain("...");
		expect(verdict.reason).toContain("corrupted output");
		expect(verdict.reason).toContain("smaller edits");
	});

	it("allows a repeated-line run below the threshold", () => {
		expect(
			checkEditInput({ edits: [{ newText: "same\nsame" }] }, { ...DEFAULT_LIMITS, maxRepeatedLines: 3 }),
		).toEqual({ ok: true });
	});

	it("allows an edit with no replacements", () => {
		expect(checkEditInput({}, DEFAULT_LIMITS)).toEqual({ ok: true });
	});
});

describe("guardGuideline", () => {
	it("names the current limits and the split advice", () => {
		const text = guardGuideline({ maxEditLines: 20, maxWriteLines: 30, maxRepeatedLines: 4 });
		expect(text).toContain("at most 20 lines");
		expect(text).toContain("at most 30 lines");
		expect(text).toContain("4 identical lines");
		expect(text).toContain("split it into several small edit calls");
	});
});

describe("checkWriteInput", () => {
	it("allows a write under the line limit", () => {
		expect(checkWriteInput({ content: lines(3) }, { ...DEFAULT_LIMITS, maxWriteLines: 3 })).toEqual({ ok: true });
	});

	it("blocks a write over the line limit and suggests a skeleton first", () => {
		const verdict = checkWriteInput({ content: lines(4) }, { ...DEFAULT_LIMITS, maxWriteLines: 3, maxEditLines: 5 });
		expect(verdict.ok).toBe(false);
		if (verdict.ok) return;
		expect(verdict.reason).toContain("one write replacement is 4 lines");
		expect(verdict.reason).toContain("Write a small skeleton first");
		expect(verdict.reason).toContain("at most 5 lines each");
	});

	it("blocks repeated lines in write content", () => {
		const verdict = checkWriteInput({ content: "same\nsame\nsame" }, { ...DEFAULT_LIMITS, maxRepeatedLines: 3 });
		expect(verdict.ok).toBe(false);
		if (verdict.ok) return;
		expect(verdict.reason).toContain("this write");
	});

	it("allows a write input with no content string", () => {
		expect(checkWriteInput({}, DEFAULT_LIMITS)).toEqual({ ok: true });
	});
});
