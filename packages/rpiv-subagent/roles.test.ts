import { describe, expect, it } from "vitest";
import { ROLE_NAMES, ROLES } from "./roles.js";

describe("ROLES", () => {
	it("has exactly the four PDCA roles", () => {
		expect([...ROLE_NAMES]).toEqual(["plan", "do", "check", "act"]);
		expect(Object.keys(ROLES).sort()).toEqual(["act", "check", "do", "plan"]);
	});

	it("gives write tools only to do and act", () => {
		for (const role of ROLE_NAMES) {
			const writes = ROLES[role].tools.some((t) => t === "edit" || t === "write");
			expect(writes, role).toBe(role === "do" || role === "act");
		}
	});

	it("loads a role prompt for every role", () => {
		for (const role of ROLE_NAMES) {
			expect(ROLES[role].prompt).toMatch(new RegExp(`You are an? ${role.toUpperCase()} subagent`));
		}
	});

	it("never loads this package into a child", () => {
		for (const role of ROLE_NAMES) {
			for (const re of ROLES[role].extensions) {
				expect(re.test("/x/packages/rpiv-subagent/index.ts")).toBe(false);
			}
		}
	});

	it("loads web tools for plan only", () => {
		expect(ROLES.plan.extensions.some((re) => re.test("/x/@hs1n/rpiv-web-tools/index.ts"))).toBe(true);
		expect(ROLES.check.extensions).toEqual([]);
	});

	it("loads the read-only bash guard for plan and check only", () => {
		for (const role of ROLE_NAMES) {
			expect(ROLES[role].readOnlyBash, role).toBe(role === "plan" || role === "check");
		}
	});
});
