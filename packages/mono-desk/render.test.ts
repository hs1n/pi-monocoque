import { describe, expect, it } from "vitest";
import { localDay, localDue } from "./render.js";

describe("local dates", () => {
	it("shows a date-only due as its local day, not the UTC day after", () => {
		const endOfDay = new Date(2026, 2, 1, 23, 59, 59, 999).toISOString();
		expect(localDue(endOfDay)).toBe("2026-03-01");
	});

	it("shows a due time as local date and time", () => {
		expect(localDue(new Date(2026, 2, 1, 9, 5).toISOString())).toBe("2026-03-01 09:05");
	});

	it("gives the local day of an update", () => {
		expect(localDay(new Date(2026, 2, 1, 20, 0).toISOString())).toBe("2026-03-01");
	});

	it("keeps stored text it cannot read", () => {
		expect(localDue("someday")).toBe("someday");
		expect(localDay("someday")).toBe("someday");
	});
});
