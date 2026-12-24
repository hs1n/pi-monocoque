import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { formatClock, prefixClock } from "./time-format.js";

export default function (pi: ExtensionAPI) {
	pi.registerMarkdownTransformer(
		(markdown, { timestamp }) => {
			if (!timestamp) return markdown;
			const date = new Date(timestamp);
			if (Number.isNaN(date.getTime())) return markdown;
			return prefixClock(markdown, formatClock(date));
		},
		{ messageTypes: ["user", "assistant"] },
	);
}
