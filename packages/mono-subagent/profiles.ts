/**
 * The three profiles — the whole dispatch surface of the `Agent` tool.
 *
 * A profile fixes what a child session may do: the tools it may call, the
 * extensions it loads, the guard inline extension that enforces its rules, and
 * the profile prompt appended to its system prompt. There is no other agent
 * identity: a specialised task (locate files, review a plan, audit a diff, fix
 * a finding) is a profile plus a task prompt.
 *
 * `scout` and `reviewer` are read-only. Neither has `edit` or `write`. Both keep
 * `bash`, because their tasks need `git log`, `git show` and `git diff` for
 * evidence, but their guard (bash-guard.ts) blocks every `bash` command that is
 * not on its read-only allowlist, and every read of a well-known secret path
 * (secret-paths.ts) through `bash`, `read`, `grep`, `find` or `ls`. Test runners are not on that list, because
 * they run project code. `scout` investigates and verifies; `reviewer` reviews
 * a diff, plan or claim and reports findings with severity and evidence.
 * `worker` carries the write tools and a full `bash`. Its guard
 * (worker-guard.ts) blocks `git push`, `sudo`, a recursive `rm` outside the
 * project and writes outside the project root, unless models.json turns it off.
 */

import type { InlineExtension } from "@earendil-works/pi-coding-agent";
import { loadPromptText } from "@hs1n/mono-sidecall";
import { BASH_GUARD_EXTENSION_NAME, readOnlyBashGuard } from "./bash-guard.js";
import { PROFILE_NAMES, type ProfileName } from "./details.js";
import { WORKER_GUARD_EXTENSION_NAME, workerGuard } from "./worker-guard.js";

export { PROFILE_NAMES, type ProfileName };

/** The one guard declaration of a profile: identity, switch, path and factory. */
export interface ProfileGuard {
	/** The inline extension name. */
	readonly name: string;
	/** The `<inline:name>` path the resource loader records. */
	readonly path: string;
	/** The guard's role in the fail-closed error message. */
	readonly label: string;
	/** True when the runner loads this guard for the dispatch. */
	readonly enabled: (options: { workerGuard?: boolean }) => boolean;
	/** The inline extension factory for a child at `cwd`. */
	readonly create: (cwd: string, profile: ProfileName) => InlineExtension;
}

function inlineGuard(spec: Omit<ProfileGuard, "path">): ProfileGuard {
	return { ...spec, path: `<inline:${spec.name}>` };
}

const READ_ONLY_BASH_GUARD: ProfileGuard = inlineGuard({
	name: BASH_GUARD_EXTENSION_NAME,
	label: "bash guard",
	enabled: () => true,
	create: (cwd, profile) => readOnlyBashGuard(profile, cwd),
});

const WORKER_GUARD: ProfileGuard = inlineGuard({
	name: WORKER_GUARD_EXTENSION_NAME,
	label: "worker guard",
	enabled: ({ workerGuard: on }) => on !== false,
	create: (cwd) => workerGuard(cwd),
});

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
	/** The guard that keeps the child inside the profile's rules. */
	readonly guard: ProfileGuard;
}

const READ_TOOLS = ["read", "grep", "find", "ls", "bash"] as const;
const WRITE_TOOLS = ["read", "grep", "find", "ls", "bash", "edit", "write"] as const;
const WEB_TOOLS = ["web_search", "web_fetch"] as const;
const WEB_TOOLS_EXTENSION = /rpiv-web-tools(?![-\w])/i;

function loadPrompt(profile: ProfileName): string {
	return loadPromptText(new URL(`./prompts/${profile}.txt`, import.meta.url));
}

export const PROFILES: Readonly<Record<ProfileName, ProfileSpec>> = {
	scout: {
		name: "scout",
		summary:
			"find facts and check claims — locate, analyse, research the web and verify with evidence. Read-only; cannot run tests.",
		tools: [...READ_TOOLS, ...WEB_TOOLS],
		extensions: [WEB_TOOLS_EXTENSION],
		prompt: loadPrompt("scout"),
		guard: READ_ONLY_BASH_GUARD,
	},
	reviewer: {
		name: "reviewer",
		summary:
			"review a diff, plan, design or claim against the code and docs with evidence — read-only; cannot run tests.",
		tools: [...READ_TOOLS, ...WEB_TOOLS],
		extensions: [WEB_TOOLS_EXTENSION],
		prompt: loadPrompt("reviewer"),
		guard: READ_ONLY_BASH_GUARD,
	},
	worker: {
		name: "worker",
		summary: "make a change — carry out a plan or fix findings: edit and write files, run commands and tests.",
		tools: WRITE_TOOLS,
		extensions: [],
		prompt: loadPrompt("worker"),
		guard: WORKER_GUARD,
	},
};
