const BLOCK_START = /^(?:\s|```|~~~|#{1,6}(?:\s|$)|>|(?:[-*+]|\d+[.)])\s|\||(?:[-*_][ \t]*){3,}(?:\r?\n|$))/;

/** Local 24-hour `HH:mm`, padded without relying on locale formatting. */
export function formatClock(date: Date): string {
	const hours = String(date.getHours()).padStart(2, "0");
	const minutes = String(date.getMinutes()).padStart(2, "0");
	return `${hours}:${minutes}`;
}

/**
 * Add `[HH:mm]` before message Markdown. Plain prose stays inline; content that
 * starts with whitespace or a Markdown block gets its own paragraph first so
 * block parsing does not change.
 */
export function prefixClock(markdown: string, clock: string): string {
	if (!markdown) return markdown;
	const label = `[${clock}]`;
	if (BLOCK_START.test(markdown)) return `${label}\n\n${markdown}`;
	return `${label} ${markdown}`;
}
