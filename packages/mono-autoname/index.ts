/**
 * mono-autoname — Pi extension. An unnamed session gets a short title from
 * its first prompt with one small side call to the session model. It never
 * blocks the prompt, never overwrites an existing name, and falls back to the
 * trimmed first line of the prompt when the model call cannot run.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { recordSideCallUsage, resolveSideCall } from "@hs1n/mono-sidecall";
import { loadAutonameConfig } from "./config.js";
import { fallbackTitle, generateSessionTitle, saysLittle } from "./title.js";

/** The text of the last assistant message in a run, or "" when it wrote none. */
function lastAssistantText(messages: readonly unknown[]): string {
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i] as { role?: unknown; content?: unknown };
		if (m?.role !== "assistant" || !Array.isArray(m.content)) continue;
		const text = m.content
			.map((part) => {
				const p = part as { type?: unknown; text?: unknown };
				return p?.type === "text" && typeof p.text === "string" ? p.text : "";
			})
			.join("\n")
			.trim();
		if (text) return text;
	}
	return "";
}

export default function (pi: ExtensionAPI): void {
	let attemptedSessionId: string | undefined;
	let pending: AbortController | undefined;
	/** A first prompt that says little, kept until its run ends so the reply can name it. */
	let deferred: { sessionId: string; prompt: string } | undefined;

	const cancelPending = () => {
		pending?.abort();
		pending = undefined;
	};

	const reset = () => {
		attemptedSessionId = undefined;
		deferred = undefined;
		cancelPending();
	};

	const currentName = (): string | undefined => {
		try {
			return pi.getSessionName();
		} catch {
			return undefined;
		}
	};

	const setName = (name: string): void => {
		try {
			pi.setSessionName(name);
		} catch {
			// best effort: naming never breaks the prompt
		}
	};

	const maybeName = async (ctx: ExtensionContext, text: string): Promise<void> => {
		const prompt = text.trim();
		if (!prompt) return;
		// `/skill:x …`, a prompt template or a command: the input hook sees it before
		// Pi expands it, so it names the command, not the task. Wait for the next prompt.
		// A first word with a second `/` is a path (`/home/me/log.txt fails`), not a command.
		if (/^\/[^\s/]+(?:\s|$)/.test(prompt)) return;
		if (!loadAutonameConfig().enabled) return;
		if (currentName()) return;

		let sessionId = "";
		try {
			sessionId = ctx.sessionManager.getSessionId();
		} catch {
			return;
		}
		if (!sessionId || attemptedSessionId === sessionId) return;
		attemptedSessionId = sessionId;
		if (saysLittle(prompt)) {
			deferred = { sessionId, prompt };
			return;
		}
		await nameFrom(ctx, sessionId, prompt);
	};

	const nameFrom = async (ctx: ExtensionContext, sessionId: string, prompt: string, reply?: string): Promise<void> => {
		cancelPending();
		const controller = new AbortController();
		pending = controller;
		try {
			const model = ctx.model;
			const completeSimple = model ? resolveSideCall(ctx.modelRegistry) : undefined;
			let title = fallbackTitle(prompt);
			if (model && completeSimple) {
				const result = await generateSessionTitle({
					completeSimple,
					model,
					sessionId: `${sessionId}-autoname`,
					prompt,
					reply,
					signal: controller.signal,
				});
				// Record the title call's usage in the parent session before any drop:
				// it was billed whether or not this result still applies. Best effort.
				if (result.report) {
					recordSideCallUsage(pi, {
						kind: "autoname",
						provider: result.report.provider,
						model: result.report.model,
						usage: result.report.usage,
						note: "session title",
					});
				}
				title = result.title;
			}
			if (controller.signal.aborted) return;
			if (currentName()) return;
			if (title) setName(title);
		} catch {
			// best effort: naming never breaks the prompt
		} finally {
			if (pending === controller) pending = undefined;
		}
	};

	pi.on("session_start", async () => reset());
	pi.on("session_shutdown", async () => reset());
	pi.on("input", (event, ctx) => {
		if (event.source === "extension") return;
		void maybeName(ctx, event.text);
	});
	pi.on("agent_end", (event, ctx) => {
		const held = deferred;
		if (!held) return;
		deferred = undefined;
		let sessionId = "";
		try {
			sessionId = ctx.sessionManager.getSessionId();
		} catch {
			return;
		}
		if (sessionId !== held.sessionId || currentName()) return;
		void nameFrom(ctx, sessionId, held.prompt, lastAssistantText(event.messages));
	});
}
