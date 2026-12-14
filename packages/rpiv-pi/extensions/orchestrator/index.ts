/**
 * Pi runtime extension for rpiv-pi — wires the session hooks and registers the
 * mono-* slash commands. Pure orchestrator: it owns zero tools (see siblings.ts).
 *
 * Composes session hooks and the slash commands. All logic lives in the
 * registrar modules; this file is the table of contents.
 *
 * Tool-owning plugins are siblings (see siblings.ts); install via /mono-setup.
 *
 * The workflow runner and its `/wf` command are gone. Multi-stage work is
 * orchestrated by hand with the `Agent` tool of the mono-subagent sibling
 * (two profiles: scout, worker). Skills name a brief, and the tool reads it
 * from the directory that brief-dirs.ts offers.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerBriefDirs } from "./brief-dirs.js";
import { registerDebugFlags } from "./debug-flag.js";
import { registerModelsConfigValidation } from "./models-config-validate.js";
import { registerRpivModelsCommand } from "./rpiv-models/index.js";
import { registerSessionCapture } from "./session-capture.js";
import { registerSessionHooks } from "./session-hooks.js";
import { registerSetupCommand } from "./setup-command.js";
import { registerSkillBracket } from "./skill-bracket.js";

export default function (pi: ExtensionAPI) {
	registerDebugFlags(pi);
	// These two register UNCONDITIONALLY and FIRST — they must work on a clean
	// install where an rpiv sibling is absent, so the missing-sibling banner and
	// /mono-setup are what guide the user to install it.
	registerSessionHooks(pi);
	registerSetupCommand(pi);
	registerRpivModelsCommand(pi); // /mono-models cascade picker
	// Warn-on-miss: surface models.json record-key typos (skills.committ)
	// that pass schema validation but silently never apply.
	registerModelsConfigValidation(pi);
	// Offer skills/_shared/briefs/ to mono-subagent's `Agent({ brief })`.
	registerBriefDirs(pi);
	// Model/effort capture for the standalone /skill: bracket: the session_start
	// hook records modelRegistry + current model + the foreground uiContext, and
	// the bracket below reads the captured baseline.
	registerSessionCapture(pi);
	// Standalone /skill: model/effort override bracket. MUST register AFTER
	// registerSessionCapture so the bracket's `getCapturedModel()` read at
	// input-arm time sees the populated baseline.
	registerSkillBracket(pi);
}
