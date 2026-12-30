/**
 * parse — the `/loop` arguments, and the short time text that the status line
 * and the notices use. Pure: no Pi API, no clock.
 */

/** The shortest fixed interval, in seconds. */
export const MIN_INTERVAL_SECONDS = 60;

/** The longest fixed interval, in seconds. */
export const MAX_INTERVAL_SECONDS = 24 * 60 * 60;

const UNIT_SECONDS: Record<string, number> = { s: 1, m: 60, h: 3600 };

export type LoopCommand =
	| { kind: "status" }
	| { kind: "off" }
	| { kind: "resume" }
	/** `intervalSeconds` is absent for a self-paced loop. */
	| { kind: "start"; prompt: string; intervalSeconds?: number }
	| { kind: "error"; message: string };

/** A first word that looks like a time: digits, then letters or nothing. */
const TIME_LIKE = /^\d+(?:\.\d+)?[a-z]*$/i;
const INTERVAL = /^(\d+)([smh])$/;

/**
 * Parse the text after `/loop`. `off` and `resume` match only as the whole
 * text. A first word that looks like a time must be a valid interval: a typo
 * such as `5min` or `5d` is an error, not the start of a self-paced prompt.
 * The prompt keeps its line breaks.
 */
export function parseLoopCommand(args: string): LoopCommand {
	const text = args.trim();
	if (text === "") return { kind: "status" };
	const lower = text.toLowerCase();
	if (lower === "off") return { kind: "off" };
	if (lower === "resume") return { kind: "resume" };
	const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(text);
	const first = match?.[1] ?? "";
	const rest = (match?.[2] ?? "").trim();
	if (!TIME_LIKE.test(first)) return { kind: "start", prompt: text };
	const interval = INTERVAL.exec(first.toLowerCase());
	if (!interval) {
		return {
			kind: "error",
			message: `Loop not started: "${first}" is not an interval. Use a number with s, m or h, for example 5m.`,
		};
	}
	const seconds = Number(interval[1]) * (UNIT_SECONDS[interval[2]] ?? 0);
	if (seconds < MIN_INTERVAL_SECONDS || seconds > MAX_INTERVAL_SECONDS) {
		return {
			kind: "error",
			message: `Loop not started: the interval ${first} is out of range. Use 60s to 24h.`,
		};
	}
	if (rest === "") {
		return {
			kind: "error",
			message: `Loop not started: give a prompt after the interval, for example /loop ${first} check CI.`,
		};
	}
	return { kind: "start", prompt: rest, intervalSeconds: seconds };
}

/** A short time text: `45s`, `4m`, `2h`, `1h 30m`. */
export function formatDelay(seconds: number): string {
	const whole = Math.max(0, Math.round(seconds));
	if (whole < 60) return `${whole}s`;
	const minutes = Math.round(whole / 60);
	if (minutes < 60) return `${minutes}m`;
	const hours = Math.floor(minutes / 60);
	const rest = minutes % 60;
	return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
}

/** `HH:mm` in local time. */
export function clockTime(at: number): string {
	const date = new Date(at);
	return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}
