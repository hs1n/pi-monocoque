/**
 * prompt — the advisor system prompt, loaded once at module init from
 * prompts/advisor-system.txt. The URL is anchored one level up (../prompts/)
 * because this module sits in advisor/ while the asset ships at the package
 * root. ESM-safe, cache-stable.
 */

import { loadPromptText } from "@hs1n/mono-sidecall";

export const ADVISOR_SYSTEM_PROMPT = loadPromptText(new URL("../prompts/advisor-system.txt", import.meta.url));
