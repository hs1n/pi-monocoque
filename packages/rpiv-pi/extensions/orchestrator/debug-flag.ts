/**
 * debug-flag — the `--mono-debug` flag. The old name `--rpiv-debug` is gone
 * since 4.0.0.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { FLAG_DEBUG } from "./constants.js";

const DESCRIPTION = "Show injected guidance and git-context messages";

export function registerDebugFlags(pi: Pick<ExtensionAPI, "registerFlag">): void {
	pi.registerFlag(FLAG_DEBUG, { description: DESCRIPTION, type: "boolean", default: false });
}

/** True when `--mono-debug` is set. */
export function isDebugFlagSet(pi: Pick<ExtensionAPI, "getFlag">): boolean {
	return !!pi.getFlag(FLAG_DEBUG);
}
