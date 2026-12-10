/**
 * The four PDCA roles — the whole dispatch surface of the `Agent` tool.
 *
 * A role fixes three things about a child session: the tools it may call, the
 * extensions it loads, and the role prompt appended to its system prompt. There
 * is no other agent identity: a specialised task (locate files, review a plan,
 * audit a diff) is a role plus a task prompt, and the prompt may point the child
 * at a brief file to read first.
 *
 * `plan` and `check` are read-only. They have no `edit` or `write` tool. They
 * keep `bash`, because the briefs need `git log`, `git show` and `git diff` for
 * evidence, but `readOnlyBash` makes the runner load the bash guard
 * (bash-guard.ts): a `bash` call that is not on its read-only allowlist is
 * blocked. Test runners are not on that list, because they run project code.
 * `do` and `act` carry the write tools and a full `bash`.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const ROLE_NAMES = ["plan", "do", "check", "act"] as const;
export type RoleName = (typeof ROLE_NAMES)[number];

export interface RoleSpec {
	readonly name: RoleName;
	/** One line shown in the tool description. */
	readonly summary: string;
	/** Tool allowlist handed to `createAgentSession({ tools })`. A tool that is not loaded is ignored. */
	readonly tools: readonly string[];
	/**
	 * Extensions the child loads, matched against each extension's resolved path.
	 * Everything else is dropped — above all this package itself, so a child can
	 * never dispatch a grandchild.
	 */
	readonly extensions: readonly RegExp[];
	/** Role prompt appended to the child's system prompt. */
	readonly prompt: string;
	/** True ⇒ the child loads the bash guard, which blocks every `bash` command that can write. */
	readonly readOnlyBash: boolean;
}

const READ_TOOLS = ["read", "grep", "find", "ls", "bash"] as const;
const WRITE_TOOLS = ["read", "grep", "find", "ls", "bash", "edit", "write"] as const;
const WEB_TOOLS = ["web_search", "web_fetch"] as const;
const WEB_TOOLS_EXTENSION = /rpiv-web-tools(?![-\w])/i;

function loadPrompt(role: RoleName): string {
	return readFileSync(fileURLToPath(new URL(`./prompts/${role}.txt`, import.meta.url)), "utf-8").trimEnd();
}

export const ROLES: Readonly<Record<RoleName, RoleSpec>> = {
	plan: {
		name: "plan",
		summary: "investigate and decide — locate, analyse, trace precedent, research the web. Read-only.",
		tools: [...READ_TOOLS, ...WEB_TOOLS],
		extensions: [WEB_TOOLS_EXTENSION],
		prompt: loadPrompt("plan"),
		readOnlyBash: true,
	},
	do: {
		name: "do",
		summary: "carry out a planned change — edit and write files, run commands.",
		tools: WRITE_TOOLS,
		extensions: [],
		prompt: loadPrompt("do"),
		readOnlyBash: false,
	},
	check: {
		name: "check",
		summary: "verify — review artifacts, audit diffs, test claims against code. Read-only.",
		tools: READ_TOOLS,
		extensions: [],
		prompt: loadPrompt("check"),
		readOnlyBash: true,
	},
	act: {
		name: "act",
		summary: "act on check findings — fix what failed, lock in what worked.",
		tools: WRITE_TOOLS,
		extensions: [],
		prompt: loadPrompt("act"),
		readOnlyBash: false,
	},
};
