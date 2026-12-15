import { describe, expect, it } from "vitest";
import {
	fullRowBudget,
	INLINE_MIN_ROWS,
	inlineRowBudget,
	mustYieldInlineSlot,
	resolvePresentation,
} from "./presentation.js";

describe("row budgets", () => {
	it("passes terminal rows through unchanged for the overlay", () => {
		expect(fullRowBudget(24)).toBe(24);
		expect(fullRowBudget(7)).toBe(7);
	});

	it("caps inline at a share of the terminal with a floor, never above the terminal", () => {
		expect(inlineRowBudget(24)).toBe(16);
		expect(inlineRowBudget(40)).toBe(28);
		expect(inlineRowBudget(16)).toBe(INLINE_MIN_ROWS);
		expect(inlineRowBudget(8)).toBe(8);
	});
});

describe("resolvePresentation", () => {
	it("holds the inline slot until released, degrading contenders to a hideable overlay", () => {
		const first = resolvePresentation();
		expect(first).toMatchObject({ overlay: false, rowBudget: inlineRowBudget });
		const second = resolvePresentation();
		expect(second).toMatchObject({ overlay: true, rowBudget: fullRowBudget, hideOnCollapse: true });
		expect(second.release).toBeUndefined();

		first.release?.();
		// Idempotent: a double release must not free a slot someone else now holds.
		const third = resolvePresentation();
		first.release?.();
		expect(resolvePresentation().overlay).toBe(true);
		third.release?.();
	});
});

describe("mustYieldInlineSlot", () => {
	it("keeps the slot when nothing is on screen, or the host cannot say", () => {
		expect(mustYieldInlineSlot({ hasOverlay: () => false })).toBe(false);
		expect(mustYieldInlineSlot({})).toBe(false);
	});

	it("yields when another overlay is already showing", () => {
		expect(mustYieldInlineSlot({ hasOverlay: () => true })).toBe(true);
	});
});
