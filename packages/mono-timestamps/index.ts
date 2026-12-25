import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { formatClock, prefixClock } from "./time-format.js";

/** Messages remembered for "label the first text block only"; older ones are dropped first. */
const FIRST_BLOCK_LIMIT = 2000;

export default function (pi: ExtensionAPI) {
	// Pi calls a transformer once per text block, so an assistant message of
	// text, tool call, text would get two labels. Remember each message's first
	// block (by its text, so a re-render on resize labels the same block) and
	// label only that one.
	const firstBlock = new Map<string, string>();

	pi.registerMarkdownTransformer(
		(markdown, { timestamp, messageId }) => {
			if (!timestamp) return markdown;
			const date = new Date(timestamp);
			if (Number.isNaN(date.getTime())) return markdown;
			if (messageId !== undefined) {
				const first = firstBlock.get(messageId);
				if (first === undefined) {
					if (firstBlock.size >= FIRST_BLOCK_LIMIT) {
						const oldest = firstBlock.keys().next().value;
						if (oldest !== undefined) firstBlock.delete(oldest);
					}
					firstBlock.set(messageId, markdown);
				} else if (first !== markdown) {
					return markdown;
				}
			}
			return prefixClock(markdown, formatClock(date));
		},
		{ messageTypes: ["user", "assistant"] },
	);
}
