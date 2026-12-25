/**
 * prompt — load a prompt text asset once at module init.
 *
 * The caller supplies a URL built from its own `import.meta.url`, so each
 * package keeps ownership of its `prompts/` files while sharing the ESM-safe,
 * cache-stable loader. Trailing whitespace is trimmed to keep prompt-cache
 * prefixes stable.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function loadPromptText(url: URL): string {
	return readFileSync(fileURLToPath(url), "utf-8").trimEnd();
}
