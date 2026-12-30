/**
 * Smoke-test provider for mono-loop: a faux model with scripted replies.
 *
 * Loaded by run.mjs with `pi -e`, never by an install (the `pi` manifest names
 * only index.ts). The loop prompt names a scenario: `SMOKE <scenario>`. The
 * reply to a loop turn depends on the scenario:
 *
 * - `fixed`: a text reply that quotes the loop header line it got, after
 *   `SAW:`. run.mjs checks that the model saw "Loop turn n of at most m".
 * - `self`: a `loop_next` call that stops the loop with the reason "smoke done".
 * - `pause`: a `bash` call `sleep 5`, so that run.mjs can abort the run.
 *
 * The reply to a tool result is a short text, so that each run ends.
 */

import { fauxAssistantMessage, fauxProvider, fauxToolCall, normalizeContext } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type Context = Parameters<typeof normalizeContext>[0];

/** The most characters of a message the reply quotes. */
const QUOTE_CHARS = 400;

function reply(context: Context) {
	const messages = normalizeContext(context).messages as Array<{ role?: string }>;
	const last = messages.at(-1);
	if (last?.role !== "user") return fauxAssistantMessage(`TOOL DONE: ${JSON.stringify(last).slice(0, QUOTE_CHARS)}`);
	const text = JSON.stringify(last);
	const scenario = /SMOKE (\w+)/.exec(text)?.[1] ?? "none";
	const header = /Loop turn \d+ of at most \d+/.exec(text)?.[0] ?? "no loop header";
	if (scenario === "self") {
		return fauxAssistantMessage(fauxToolCall("loop_next", { delaySeconds: 60, reason: "smoke done", stop: true }), {
			stopReason: "toolUse",
		});
	}
	if (scenario === "pause") {
		return fauxAssistantMessage(fauxToolCall("bash", { command: "sleep 5" }), { stopReason: "toolUse" });
	}
	return fauxAssistantMessage(`SAW: ${header}`);
}

export default function (pi: ExtensionAPI) {
	const faux = fauxProvider({ provider: "smoke", models: [{ id: "m" }] });
	faux.setResponses(Array.from({ length: 200 }, () => reply));
	pi.registerProvider(faux.provider);
}
