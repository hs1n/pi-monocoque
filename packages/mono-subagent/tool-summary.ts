/**
 * tool-summary — one short line that says what a child's tool call does.
 *
 * The running view and the overview widget show the line, for example
 * `bash: git log -5` or `edit: src/foo.ts`. A line is at most
 * `TOOL_SUMMARY_MAX_CHARS` characters. It never holds file contents: `edit` and
 * `write` show only the path, `bash` shows only the first line of the command,
 * and an unknown tool shows only a safe short argument such as `path` or
 * `query`. Pure code, and it never throws: unknown arguments give the tool name.
 */

/** The most characters in one summary line. */
export const TOOL_SUMMARY_MAX_CHARS = 80;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/**
 * Text safe to show in the terminal, line breaks kept: whole escape sequences
 * (CSI, OSC), other C0 and C1 controls and bidi overrides are removed, a tab
 * becomes a space. Child output and prompts can quote files or web pages, so
 * they can hold an OSC 52 clipboard write or a "conceal" SGR.
 */
export function terminalText(text: string): string {
	return text
		.replace(/(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]/g, "")
		.replace(/(?:\u001b\]|\u009d)[^\u0007\u009c\u001b]*(?:\u0007|\u009c|\u001b\\)?/g, "")
		.replace(/\u001b./g, "")
		.replace(/\r\n?/g, "\n")
		.replace(/[\u2028\u2029]/g, "\n")
		.replace(/\t/g, " ")
		.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, "")
		.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "");
}

/** The first non-blank line, with control characters and runs of whitespace made one space. */
export function oneLine(text: string): string {
	const line =
		terminalText(text)
			.split("\n")
			.find((l) => l.trim() !== "") ?? "";
	return line.trim().replace(/\s+/g, " ");
}

/** Truncate by code point, so an emoji or other astral character is never split. */
export function clipText(text: string, max: number): string {
	const chars = Array.from(text);
	if (chars.length <= max) return text;
	return `${chars.slice(0, Math.max(0, max - 1)).join("")}…`;
}

/** Argument keys that can never hold file contents. */
const SAFE_ARG_KEYS = ["path", "file", "url", "command", "pattern", "query"];

/** The part after `<tool>: `, or undefined when the arguments say nothing useful. */
function argumentText(toolName: string, args: Record<string, unknown>): string | undefined {
	const line = (value: unknown) => {
		const text = str(value);
		return text ? oneLine(text) : undefined;
	};
	switch (toolName) {
		case "bash":
			return line(args.command);
		case "read": {
			const path = line(args.path);
			if (!path) return undefined;
			const offset = typeof args.offset === "number" ? `:${args.offset}` : "";
			return `${path}${offset}`;
		}
		case "edit":
		case "write":
		case "ls":
			return line(args.path);
		case "grep":
		case "find": {
			const pattern = line(args.pattern);
			const path = line(args.path);
			if (!pattern) return path;
			return path ? `${pattern} in ${path}` : pattern;
		}
		case "web_search":
			return line(args.query);
		case "web_fetch":
			return line(args.url);
		default: {
			// An unknown tool: only a known short argument, never an arbitrary string
			// argument such as `content`, which could hold file contents.
			for (const key of SAFE_ARG_KEYS) {
				const text = line(args[key]);
				if (text) return text;
			}
			return undefined;
		}
	}
}

/** `bash: git log -5`, `edit: src/foo.ts`, or the tool name alone. */
export function summarizeToolCall(toolName: string, args: unknown): string {
	const name = str(toolName) ?? "tool";
	try {
		const text = isRecord(args) ? argumentText(name, args) : undefined;
		return clipText(text ? `${name}: ${text}` : name, TOOL_SUMMARY_MAX_CHARS);
	} catch {
		return clipText(name, TOOL_SUMMARY_MAX_CHARS);
	}
}
