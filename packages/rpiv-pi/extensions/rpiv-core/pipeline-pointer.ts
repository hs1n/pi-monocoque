/**
 * Pipeline pointer — a compact, model-visible index of the pipeline stage skills.
 *
 * Most of the pipeline/fanout skills carry `disable-model-invocation: true`
 * (issue #77), so Pi excludes their descriptions from the system prompt (~3k
 * tokens saved per session, multiplied across workflow children). That also
 * removes the model's only map from user intent ("help me design this") to the
 * stage commands. This module buys that discoverability back for ~120 tokens: a
 * hidden message listing the commands so the agent can route the developer to
 * `/skill:<name>` instead of improvising the workflow itself.
 *
 * Three of the stages are vendored from upstream (see `skills/matt-pocock/`). `implement` keeps upstream's `disable-model-invocation:
 * true`, so it behaves like the rest of the stages; `research` and `code-review`
 * do not carry the flag, so the model can invoke them directly. All three stay in
 * the ordered list below, because the order is the map.
 *
 * Injected at `session_start`. After `session_compact`, session-hooks folds this
 * constant into ONE deferred `before_agent_start` message on that exact session's
 * next real user turn. It is never sent from the compaction hook: that would queue
 * a steering item into overflow recovery and displace the interrupted task.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { MSG_TYPE_PIPELINE_INDEX } from "./constants.js";
import { isDebugFlagSet } from "./debug-flag.js";

/**
 * Keep this in sync with the skill set under packages/rpiv-pi/skills/. Grouping
 * mirrors the tiers from issue #77: ordered pipeline stages, other explicit-only
 * commands, and workflow-internal fanout units the agent must never suggest.
 * `quick-plan` is a stage: it is the planner for small work, next to `blueprint`.
 * `research`, `implement` and `code-review` are vendored upstream skills and are
 * NOT explicit-only; they stay in the ordered list because the order is the map.
 */
export const PIPELINE_POINTER = [
	"[mono pipeline index — reference material, NOT a task. Most pipeline stage",
	"skills are hidden from the skill list and run only when the developer explicitly",
	"invokes /skill:<name>. Never start a stage yourself; when the user's request",
	"matches one, point them at the command.]",
	"",
	"Pipeline stages (in order): /skill:discover → /skill:research",
	"(or /skill:explore to weigh approaches first) → /skill:blueprint",
	"(or /skill:quick-plan for small work) → /skill:implement → /skill:validate",
	"Other explicit-only commands: /skill:revise, /skill:elaborate,",
	"/skill:architecture-review, /skill:frontend-design",
	"Workflow-internal (never suggest): acceptance",
].join("\n");

export function injectPipelinePointer(pi: ExtensionAPI): void {
	pi.sendMessage({
		customType: MSG_TYPE_PIPELINE_INDEX,
		content: PIPELINE_POINTER,
		display: isDebugFlagSet(pi),
	});
}
