import { describe, expect, it, vi } from "vitest";
import { TavilyProvider } from "./tavily.js";

describe("TavilyProvider key validation", () => {
	it.each(["tvly-SECRET\nSECOND", "tvly-SECRET\r\nSECOND", "tvly-SECRET SECOND", "tvly-SECRET\u2026"])(
		"rejects a key that is not a valid header value, and does not show it (%j)",
		async (key) => {
			const fetchSpy = vi.fn();
			vi.stubGlobal("fetch", fetchSpy);
			const error = await new TavilyProvider(key).search("q", 5).catch((e: Error) => e);
			expect(error).toBeInstanceOf(Error);
			expect((error as Error).message).toContain("TAVILY_API_KEY contains");
			expect((error as Error).message).not.toContain("SECRET");
			expect(fetchSpy).not.toHaveBeenCalled();
		},
	);
});
