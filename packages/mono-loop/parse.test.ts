import { describe, expect, it } from "vitest";
import { clockTime, formatDelay, parseLoopCommand } from "./parse.js";

describe("parseLoopCommand", () => {
	it("reads the status, off and resume forms", () => {
		expect(parseLoopCommand("")).toEqual({ kind: "status" });
		expect(parseLoopCommand("   ")).toEqual({ kind: "status" });
		expect(parseLoopCommand("off")).toEqual({ kind: "off" });
		expect(parseLoopCommand(" OFF ")).toEqual({ kind: "off" });
		expect(parseLoopCommand("resume")).toEqual({ kind: "resume" });
	});

	it("reads off and resume only as the whole text", () => {
		expect(parseLoopCommand("off the hook check")).toEqual({ kind: "start", prompt: "off the hook check" });
		expect(parseLoopCommand("resume the deploy")).toEqual({ kind: "start", prompt: "resume the deploy" });
	});

	it("reads an interval in s, m and h", () => {
		expect(parseLoopCommand("5m check CI on main")).toEqual({
			kind: "start",
			prompt: "check CI on main",
			intervalSeconds: 300,
		});
		expect(parseLoopCommand("90s poll")).toEqual({ kind: "start", prompt: "poll", intervalSeconds: 90 });
		expect(parseLoopCommand("2H poll")).toEqual({ kind: "start", prompt: "poll", intervalSeconds: 7200 });
	});

	it("starts a self-paced loop when the first word is not a time", () => {
		expect(parseLoopCommand("check CI on main")).toEqual({ kind: "start", prompt: "check CI on main" });
	});

	it("keeps the line breaks of the prompt", () => {
		expect(parseLoopCommand("5m line one\nline two")).toEqual({
			kind: "start",
			prompt: "line one\nline two",
			intervalSeconds: 300,
		});
	});

	it("accepts the limits 60s and 24h, and refuses a value outside them", () => {
		expect(parseLoopCommand("60s x")).toMatchObject({ intervalSeconds: 60 });
		expect(parseLoopCommand("1m x")).toMatchObject({ intervalSeconds: 60 });
		expect(parseLoopCommand("24h x")).toMatchObject({ intervalSeconds: 86_400 });
		expect(parseLoopCommand("59s x")).toMatchObject({ kind: "error" });
		expect(parseLoopCommand("25h x")).toMatchObject({ kind: "error" });
		expect(parseLoopCommand("0m x")).toMatchObject({ kind: "error" });
	});

	it("refuses a word that looks like a time but is not an interval", () => {
		for (const word of ["5min", "5d", "5", "1.5m", "10sec"]) {
			const parsed = parseLoopCommand(`${word} check CI`);
			expect(parsed.kind).toBe("error");
			expect(parsed.kind === "error" && parsed.message).toContain(word);
		}
	});

	it("refuses an interval with no prompt", () => {
		expect(parseLoopCommand("5m")).toMatchObject({ kind: "error" });
		expect(parseLoopCommand("5m   ")).toMatchObject({ kind: "error" });
	});
});

describe("formatDelay", () => {
	it("gives a short text", () => {
		expect(formatDelay(45)).toBe("45s");
		expect(formatDelay(240)).toBe("4m");
		expect(formatDelay(3600)).toBe("1h");
		expect(formatDelay(5400)).toBe("1h 30m");
		expect(formatDelay(-3)).toBe("0s");
	});
});

describe("clockTime", () => {
	it("gives HH:mm in local time", () => {
		expect(clockTime(new Date(2026, 0, 1, 9, 5).getTime())).toBe("09:05");
	});
});
