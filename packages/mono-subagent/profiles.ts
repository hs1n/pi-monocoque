/**
 * The three profiles — the whole dispatch surface of the `Agent` tool.
 *
 * A profile fixes three things about a child session: the tools it may call,
 * the extensions it loads, and the profile prompt appended to its system
 * prompt. There is no other agent identity: a specialised task (locate files,
 * review a plan, audit a diff, fix a finding) is a profile plus a task prompt.
 *
 * `scout` and `reviewer` are read-only. Neither has `edit` or `write`. Both keep
 * `bash`, because their tasks need `git log`, `git show` and `git diff` for
 * evidence, but `readOnlyBash` makes the runner load the bash guard
 * (bash-guard.ts): a `bash` call that is not on its read-only allowlist is
 * blocked. Test runners are not on that list, because they run project code.
 * `scout` investigates and verifies; `reviewer` reviews a diff, plan or claim
 * and reports findings with severity and evidence. `worker` carries the write
 * tools and a full `bash`. `writeGuard` makes the runner load the worker guard
 * (worker-guard.ts): it blocks `git push`, `sudo`, a recursive `rm` outside the
 * project and writes outside the project root, unless models.json turns it off.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PROFILE_NAMES, type ProfileName } from "./details.js";

export { PROFILE_NAMES, type ProfileName };

export interface ProfileSpec {
	readonly name: ProfileName;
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
	/** Profile prompt appended to the child's system prompt. */
	readonly prompt: string;
	/** True ⇒ the child loads the bash guard, which blocks every `bash` command that can write. */
	readonly readOnlyBash: boolean;
	/**
	 * True ⇒ the child loads the worker guard, which blocks the operations that
	 * cannot be undone or that reach outside the project. `"workerGuard": false`
	 * in models.json turns it off.
	 */
	readonly writeGuard: boolean;
}

const READ_TOOLS = ["read", "grep", "find", "ls", "bash"] as const;
const WRITE_TOOLS = ["read", "grep", "find", "ls", "bash", "edit", "write"] as const;
const WEB_TOOLS = ["web_search", "web_fetch"] as const;
const WEB_TOOLS_EXTENSION = /rpiv-web-tools(?![-\w])/i;

function loadPrompt(profile: ProfileName): string {
	return readFileSync(fileURLToPath(new URL(`./prompts/${profile}.txt`, import.meta.url)), "utf-8").trimEnd();
}

export const PROFILES: Readonly<Record<ProfileName, ProfileSpec>> = {
	scout: {
		name: "scout",
		summary:
			"find facts and check claims — locate, analyse, research the web and verify with evidence. Read-only; cannot run tests.",
		tools: [...READ_TOOLS, ...WEB_TOOLS],
		extensions: [WEB_TOOLS_EXTENSION],
		prompt: loadPrompt("scout"),
		readOnlyBash: true,
		writeGuard: false,
	},
	reviewer: {
		name: "reviewer",
		summary:
			"review a diff, plan, design or claim against the code and docs with evidence — read-only; cannot run tests.",
		tools: [...READ_TOOLS, ...WEB_TOOLS],
		extensions: [WEB_TOOLS_EXTENSION],
		prompt: loadPrompt("reviewer"),
		readOnlyBash: true,
		writeGuard: false,
	},
	worker: {
		name: "worker",
		summary: "make a change — carry out a plan or fix findings: edit and write files, run commands and tests.",
		tools: WRITE_TOOLS,
		extensions: [],
		prompt: loadPrompt("worker"),
		readOnlyBash: false,
		writeGuard: true,
	},
};
