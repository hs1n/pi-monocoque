/**
 * debug-flag — the `--mono-debug` flag and its old name `--rpiv-debug`.
 *
 * Pi's `registerFlag` has no alias field, so the old name is a second boolean
 * flag. The debug mode is on when either flag is set.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { FLAG_DEBUG, LEGACY_FLAG_DEBUG } from "./constants.js";

const DESCRIPTION = "Show injected guidance and git-context messages";

export function registerDebugFlags(pi: Pick<ExtensionAPI, "registerFlag">): void {
	pi.registerFlag(FLAG_DEBUG, { description: DESCRIPTION, type: "boolean", default: false });
	pi.registerFlag(LEGACY_FLAG_DEBUG, {
		description: `Alias of --${FLAG_DEBUG} (old name).`,
		type: "boolean",
		default: false,
	});
}

/** True when `--mono-debug` or its old name `--rpiv-debug` is set. */
export function isDebugFlagSet(pi: Pick<ExtensionAPI, "getFlag">): boolean {
	return !!pi.getFlag(FLAG_DEBUG) || !!pi.getFlag(LEGACY_FLAG_DEBUG);
}
