/**
 * tool-summary — one short line that says what a child's tool call does.
 *
 * The running view and the overview widget show the line, for example
 * `bash: git log -5` or `edit: src/foo.ts`. A line is at most
 * `TOOL_SUMMARY_MAX_CHARS` characters. It never holds file contents: `edit` and
 * `write` show only the path, and `bash` shows only the first line of the
 * command. Pure code, and it never throws: unknown arguments give the tool name.
 */

/** The most characters in one summary line. */
export const TOOL_SUMMARY_MAX_CHARS = 80;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/** The first non-blank line, with runs of whitespace made one space. */
function oneLine(text: string): string {
	const line = text.split("\n").find((l) => l.trim() !== "") ?? "";
	return line.trim().replace(/\s+/g, " ");
}

function clip(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** The part after `<tool>: `, or undefined when the arguments say nothing useful. */
function argumentText(toolName: string, args: Record<string, unknown>): string | undefined {
	switch (toolName) {
		case "bash":
			return str(args.command) && oneLine(args.command as string);
		case "read": {
			const path = str(args.path);
			if (!path) return undefined;
			const offset = typeof args.offset === "number" ? `:${args.offset}` : "";
			return `${path}${offset}`;
		}
		case "edit":
		case "write":
		case "ls":
			return str(args.path);
		case "grep":
		case "find": {
			const pattern = str(args.pattern);
			const path = str(args.path);
			if (!pattern) return path;
			return path ? `${oneLine(pattern)} in ${path}` : oneLine(pattern);
		}
		case "web_search":
			return str(args.query) && oneLine(args.query as string);
		case "web_fetch":
			return str(args.url);
		default: {
			// An unknown tool: show its first short string argument, if any.
			for (const value of Object.values(args)) {
				const text = str(value);
				if (text) return oneLine(text);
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
		return clip(text ? `${name}: ${text}` : name, TOOL_SUMMARY_MAX_CHARS);
	} catch {
		return clip(name, TOOL_SUMMARY_MAX_CHARS);
	}
}
