/**
 * sidecall tests — the runtime-facade lookup this module owns.
 */

import type { Message } from "@earendil-works/pi-ai";
import { describe, expect, it, vi } from "vitest";
import { resolveSideCall, stripToolDeclarations } from "./advisor/sidecall.js";

describe("resolveSideCall", () => {
	it("returns the runtime's own bound completeSimple", async () => {
		const runtime = {
			completeSimple: vi.fn(function (this: unknown) {
				expect(this).toBe(runtime);
				return Promise.resolve(undefined as never);
			}),
		};
		const completeSimple = resolveSideCall({ runtime });

		expect(completeSimple).toBeTypeOf("function");
		await completeSimple?.(undefined as never, undefined as never);
		expect(runtime.completeSimple).toHaveBeenCalledOnce();
	});

	it("returns undefined for missing or malformed runtime facades", () => {
		expect(resolveSideCall(undefined)).toBeUndefined();
		expect(resolveSideCall({ runtime: null })).toBeUndefined();
		expect(resolveSideCall({ runtime: { completeSimple: "not-a-function" } })).toBeUndefined();
	});

	it("returns undefined, rather than throwing, when reading the slot itself throws", () => {
		const registry = {
			get runtime(): unknown {
				throw new Error("private host shape");
			},
		};
		expect(resolveSideCall(registry)).toBeUndefined();
	});
});

describe("stripToolDeclarations", () => {
	const userMessage = { role: "user", content: [{ type: "text", text: "hi" }], timestamp: 0 } as unknown as Message;
	const systemWithTools = {
		role: "system",
		content: [{ type: "text", text: "you have tools" }],
		timestamp: 0,
		toolsAdded: [{ name: "advisor" }],
		toolsRemoved: [{ name: "bash" }],
	} as unknown as Message;

	it("returns the same array when no system message declares tools", () => {
		const messages = [userMessage];
		expect(stripToolDeclarations(messages)).toBe(messages);
	});

	it("drops the deltas and keeps the prompt text by reference", () => {
		const [, stripped] = stripToolDeclarations([userMessage, systemWithTools]);
		expect((stripped as { toolsAdded?: unknown }).toolsAdded).toBeUndefined();
		expect((stripped as { toolsRemoved?: unknown }).toolsRemoved).toBeUndefined();
		expect(stripped.content).toBe(systemWithTools.content);
		// Untouched neighbours keep their identity.
		const untouched = [systemWithTools, userMessage];
		expect(stripToolDeclarations(untouched)[1]).toBe(userMessage);
	});
});
