import { describe, expect, it } from "vitest";
import { summarizeToolCall, TOOL_SUMMARY_MAX_CHARS } from "./tool-summary.js";

describe("summarizeToolCall", () => {
	it("shows the first line of a bash command", () => {
		expect(summarizeToolCall("bash", { command: "git log -5" })).toBe("bash: git log -5");
		expect(summarizeToolCall("bash", { command: "\n  cd src &&   ls\nrm -rf x" })).toBe("bash: cd src && ls");
	});

	it("shows only the path for edit and write, never the contents", () => {
		const edit = summarizeToolCall("edit", { path: "src/foo.ts", edits: [{ oldText: "SECRET", newText: "x" }] });
		const write = summarizeToolCall("write", { path: "a.txt", content: "SECRET" });
		expect(edit).toBe("edit: src/foo.ts");
		expect(write).toBe("write: a.txt");
		expect(edit + write).not.toContain("SECRET");
	});

	it("summarizes read, grep, find, ls and the web tools", () => {
		expect(summarizeToolCall("read", { path: "a.ts", offset: 40 })).toBe("read: a.ts:40");
		expect(summarizeToolCall("grep", { pattern: "TODO", path: "src" })).toBe("grep: TODO in src");
		expect(summarizeToolCall("find", { pattern: "*.ts" })).toBe("find: *.ts");
		expect(summarizeToolCall("ls", { path: "." })).toBe("ls: .");
		expect(summarizeToolCall("web_search", { query: "pi agent" })).toBe("web_search: pi agent");
		expect(summarizeToolCall("web_fetch", { url: "https://x.dev" })).toBe("web_fetch: https://x.dev");
	});

	it("cuts a long line to the limit with an ellipsis", () => {
		const out = summarizeToolCall("bash", { command: `echo ${"x".repeat(200)}` });
		expect(out).toHaveLength(TOOL_SUMMARY_MAX_CHARS);
		expect(out.endsWith("…")).toBe(true);
	});

	it("falls back to the tool name for missing or odd arguments", () => {
		expect(summarizeToolCall("bash", undefined)).toBe("bash");
		expect(summarizeToolCall("bash", { command: 42 })).toBe("bash");
		expect(summarizeToolCall("edit", [])).toBe("edit");
		expect(summarizeToolCall("", {})).toBe("tool");
	});

	it("shows only a safe argument of an unknown tool, never content", () => {
		expect(summarizeToolCall("todo", { n: 1, title: "write tests" })).toBe("todo");
		expect(summarizeToolCall("custom", { path: "src/a.ts" })).toBe("custom: src/a.ts");
		expect(summarizeToolCall("save_file", { content: "SECRET" })).toBe("save_file");
	});

	it("keeps every summary on one line, even with newlines in a path or url", () => {
		expect(summarizeToolCall("edit", { path: "a\nb" })).toBe("edit: a");
		expect(summarizeToolCall("web_fetch", { url: "https://x\n/dev" })).toBe("web_fetch: https://x");
		expect(summarizeToolCall("read", { path: "a\u001b[31mb" })).toBe("read: a [31mb");
	});

	it("truncates by code point and never splits an emoji", () => {
		const out = summarizeToolCall("edit", { path: "😀".repeat(100) });
		expect(out.endsWith("…")).toBe(true);
		expect(out).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
		expect(Array.from(out).length).toBe(TOOL_SUMMARY_MAX_CHARS);
	});
});
