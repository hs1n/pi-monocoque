/**
 * ANSI styling for the `desk` CLI. Styles wrap text that has already been
 * through `clean()`, so the only escape sequences on screen are these.
 *
 * Color is on when stdout is a terminal, unless `NO_COLOR` is set
 * (https://no-color.org); `FORCE_COLOR` (any value but `0`) turns it on anyway.
 */

export interface Style {
	readonly enabled: boolean;
	bold(text: string): string;
	dim(text: string): string;
	red(text: string): string;
	green(text: string): string;
	yellow(text: string): string;
	cyan(text: string): string;
	magenta(text: string): string;
}

const CODES = {
	bold: [1, 22],
	dim: [2, 22],
	red: [31, 39],
	green: [32, 39],
	yellow: [33, 39],
	cyan: [36, 39],
	magenta: [35, 39],
} as const;

export function makeStyle(enabled: boolean): Style {
	const wrap =
		([open, close]: readonly [number, number]) =>
		(text: string): string =>
			enabled && text ? `\u001b[${open}m${text}\u001b[${close}m` : text;
	return {
		enabled,
		bold: wrap(CODES.bold),
		dim: wrap(CODES.dim),
		red: wrap(CODES.red),
		green: wrap(CODES.green),
		yellow: wrap(CODES.yellow),
		cyan: wrap(CODES.cyan),
		magenta: wrap(CODES.magenta),
	};
}

/** Whether to color output written to a stream with `isTTY`. */
export function wantsColor(env: NodeJS.ProcessEnv, isTTY: boolean | undefined): boolean {
	if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== "0") return true;
	if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return false;
	return isTTY === true;
}

/** Visible width of `text`, ignoring the escapes `makeStyle` adds. */
export function visibleLength(text: string): number {
	return text.replace(/\u001b\[\d+m/g, "").length;
}

/** `text` padded to `width` visible columns. */
export function padVisible(text: string, width: number): string {
	return text + " ".repeat(Math.max(0, width - visibleLength(text)));
}
