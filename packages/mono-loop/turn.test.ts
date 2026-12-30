import { describe, expect, it } from "vitest";
import { clampNextSeconds, nextSelfPacedDelay, turnContent } from "./turn.js";

const request = (delaySeconds: number, noop = false) => ({ delaySeconds, reason: "r", stop: false, noop });

describe("clampNextSeconds", () => {
	it("clamps to [60, 3600]", () => {
		expect(clampNextSeconds(10)).toBe(60);
		expect(clampNextSeconds(600)).toBe(600);
		expect(clampNextSeconds(99_999)).toBe(3600);
		expect(clampNextSeconds(Number.NaN)).toBe(1200);
	});
});

describe("nextSelfPacedDelay", () => {
	it("gives 1200 s and a missed call when the run did not call loop_next", () => {
		expect(nextSelfPacedDelay(undefined, 2)).toEqual({ delaySeconds: 1200, noopStreak: 0, missed: true });
	});

	it("uses the clamped request, and a turn that is not a noop resets the streak", () => {
		expect(nextSelfPacedDelay(request(30), 2)).toEqual({ delaySeconds: 60, noopStreak: 0, missed: false });
	});

	it("doubles the delay from the third noop in a row, up to 3600 s", () => {
		let streak = 0;
		const delays: number[] = [];
		for (let i = 0; i < 4; i++) {
			const next = nextSelfPacedDelay(request(600, true), streak);
			streak = next.noopStreak;
			delays.push(next.delaySeconds);
		}
		expect(delays).toEqual([600, 600, 1200, 1200]);
		expect(nextSelfPacedDelay(request(3000, true), 2).delaySeconds).toBe(3600);
	});
});

describe("turnContent", () => {
	const startedAt = new Date(2026, 0, 1, 14, 5).getTime();

	it("puts one header line before the prompt", () => {
		expect(turnContent({ prompt: "check CI", turn: 3, maxTurns: 20, startedAt, selfPaced: false })).toBe(
			"Loop turn 3 of at most 20. Started by /loop at 14:05.\n\ncheck CI",
		);
	});

	it("adds the loop_next rule in self-paced mode, and the missed note once asked", () => {
		const text = turnContent({ prompt: "check CI", turn: 1, maxTurns: 20, startedAt, selfPaced: true });
		expect(text).toContain("call loop_next once");
		expect(text).not.toContain("did not call");
		const missed = turnContent({
			prompt: "check CI",
			turn: 2,
			maxTurns: 20,
			startedAt,
			selfPaced: true,
			missed: true,
		});
		expect(missed).toContain("Your last loop turn did not call loop_next, so the loop waited 1200 s.");
	});
});
