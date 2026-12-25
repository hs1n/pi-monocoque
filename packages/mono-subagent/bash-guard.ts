/**
 * bash-guard — keep the `bash` tool of the read-only profiles (scout, reviewer) read-only.
 *
 * The profile prompt alone is a request, not a control. This guard is the control:
 * an inline extension in the child session blocks each `bash` call whose command
 * is not on a small allowlist of read-only commands. The default is deny.
 *
 * The rules:
 * - Split the command into segments at `|`, `||`, `&&`, `;` and newlines, with
 *   shell quotes respected. Each segment must pass on its own. A `#` comment
 *   at the start of a word runs to the end of the line.
 * - Block redirection (`>`, `<`, `>>`, `<(`, `>(`), except fd copies
 *   (`>&1`, `>&2`) and redirects to `/dev/null`, which write no file. Also
 *   block a background `&`, command substitution (`$(…)`, backticks) and a
 *   variable assignment before a command.
 * - Block every variable or parameter expansion (`$VAR`, `${…}`, `$'…'`
 *   outside single quotes), because the guard reads the literal command line
 *   and cannot see what the shell expands.
 * - The first word of a segment must be a read-only command from `READ_ONLY`.
 * - Some read-only commands have options that write files or run programs. The
 *   guard blocks those options (`find -delete`, `sort -o`, `git diff --output`…).
 * - `git` runs only the subcommands in `GIT_READ_ONLY`, with no global option
 *   except `--no-pager` and `-C <dir>`. A `-c key=value` option can make git run
 *   a program, so the guard blocks it.
 *
 * Test runners, linters and build tools are NOT on the list: they run project
 * code, which can write files. A task that must run tests goes to `worker`.
 */

import { type ExtensionAPI, type InlineExtension, isToolCallEventType } from "@earendil-works/pi-coding-agent";
import { FIND_BLOCKED_OPTIONS, type GuardVerdict, matchesOption } from "@hs1n/mono-guard-rules";

export const BASH_GUARD_EXTENSION_NAME = "mono-subagent-read-only-bash";

/** Commands that only read. Value: options that make the command write or run a program. */
const READ_ONLY: Readonly<Record<string, readonly string[]>> = {
	cd: [],
	cat: [],
	head: [],
	tail: [],
	wc: [],
	ls: [],
	pwd: [],
	echo: [],
	printf: ["-v"],
	grep: [],
	egrep: [],
	fgrep: [],
	rg: ["--pre", "--pre-glob", "--hostname-bin"],
	find: FIND_BLOCKED_OPTIONS,
	file: ["-C", "--compile"],
	stat: [],
	du: [],
	tree: ["-o"],
	which: [],
	sort: ["-o", "--output", "--compress-program"],
	cut: [],
	tr: [],
	diff: [],
	cmp: [],
	basename: [],
	dirname: [],
	realpath: [],
	readlink: [],
	jq: [],
	nl: [],
	true: [],
	git: [],
};

/** Options blocked for every read-only git subcommand: they write a file or run a program. */
const GIT_ALWAYS_BLOCKED: readonly string[] = ["--output", "--ext-diff", "--textconv"];

/** git subcommands that only read. Value: options that make it write or run a program. */
const GIT_READ_ONLY: Readonly<Record<string, readonly string[]>> = {
	log: ["--output", "--ext-diff", "--textconv"],
	show: ["--output", "--ext-diff", "--textconv"],
	diff: ["--output", "--ext-diff", "--textconv"],
	status: [],
	blame: [],
	grep: ["-O", "--open-files-in-pager", "--textconv"],
	"ls-files": [],
	"ls-tree": [],
	"rev-parse": [],
	"rev-list": [],
	describe: [],
	shortlog: [],
	"cat-file": ["--filters", "--textconv"],
	"merge-base": [],
	"show-ref": [],
	"name-rev": [],
};

/** `git branch` lists only with these options. */
const GIT_BRANCH_LIST_OPTIONS = new Set([
	"-a",
	"-r",
	"-v",
	"-vv",
	"-l",
	"--all",
	"--remotes",
	"--list",
	"--show-current",
	"--verbose",
	"--no-color",
]);
/** `git branch --list <pattern>` also takes pattern operands. */
const GIT_BRANCH_LIST_MODE = new Set(["-l", "--list", "--contains", "--merged", "--no-merged", "--points-at"]);
/** Short options of `git branch` that only list: `-a`, `-r`, `-v`, `-l`, in any cluster (`-av`). */
const GIT_BRANCH_SHORT = /^-[arvl]+$/;

const deny = (reason: string): GuardVerdict => ({ ok: false, reason });
const ALLOW: GuardVerdict = { ok: true };

/** `>&1`, `>&2` and `>/dev/null`: they write no file. */
const HARMLESS_REDIRECT = /^>(?:&[12]|\s*\/dev\/null)(?=$|[\s|;&])/;

/**
 * Split a command into segments of words. Quotes group words and hide
 * operators. Returns a reason string when the command has a construct the
 * guard does not allow.
 *
 * This tokenizer stays separate from the deny-list parser in
 * `@hs1n/mono-guard-rules` (see ADR-0014): the allowlist rejects every variable
 * expansion, command substitution and redirect, while the deny-list parser
 * decodes quotes, escapes and ANSI-C strings, marks expansions dynamic with
 * placeholders, and records redirects, heredocs, process substitutions and
 * nested scripts as data to check later. Only option matching and the `find`
 * blocked-option list are shared.
 */
function tokenize(command: string): string[][] | string {
	const segments: string[][] = [];
	let words: string[] = [];
	let word = "";
	let inWord = false;
	let quote: "'" | '"' | null = null;
	const endWord = () => {
		if (inWord) words.push(word);
		word = "";
		inWord = false;
	};
	const endSegment = () => {
		endWord();
		if (words.length > 0) segments.push(words);
		words = [];
	};
	for (let i = 0; i < command.length; i++) {
		const c = command[i];
		const next = command[i + 1];
		if (quote === "'") {
			if (c === "'") quote = null;
			else word += c;
			continue;
		}
		if (quote === '"') {
			if (c === '"') quote = null;
			else if (c === "\\" && next !== undefined) word += command[++i];
			else if (c === "`") return "command substitution (backticks)";
			else if (c === "$") {
				if (next === "(") return "command substitution ($(…))";
				return "a variable expansion";
			} else word += c;
			continue;
		}
		if (c === "`") return "command substitution (backticks)";
		if (c === "$") {
			if (next === "(") return "command substitution ($(…))";
			return "a variable expansion";
		}
		if (c === "#" && !inWord) {
			const nl = command.indexOf("\n", i);
			i = nl < 0 ? command.length : nl - 1;
			continue;
		}
		if (c === "'" || c === '"') {
			quote = c;
			inWord = true;
		} else if (c === "\\") {
			if (next === "\n") i++;
			else if (next !== undefined) {
				word += command[++i];
				inWord = true;
			}
		} else if (c === ">" || c === "<") {
			const harmless = c === ">" && HARMLESS_REDIRECT.exec(command.slice(i));
			if (!harmless || (inWord && !/^[12]$/.test(word))) return "redirection";
			// `2>&1` or `2>/dev/null`: drop the fd digit and the redirect.
			i += harmless[0].length - 1;
			word = "";
			inWord = false;
		} else if (c === "&") {
			if (next !== "&") return "a background job (&)";
			i++;
			endSegment();
		} else if (c === "|" || c === ";" || c === "\n") {
			if (c === "|" && next === "|") i++;
			endSegment();
		} else if (c === " " || c === "\t") {
			endWord();
		} else {
			word += c;
			inWord = true;
		}
	}
	if (quote) return "an unclosed quote";
	endSegment();
	return segments;
}

function checkOptions(command: string, args: readonly string[], blocked: readonly string[]): GuardVerdict {
	for (const arg of args) {
		const hit = blocked.find((option) => matchesOption(arg, option));
		if (hit) return deny(`\`${command} ${hit}\` can write files or run a program`);
	}
	return ALLOW;
}

function checkGit(args: readonly string[]): GuardVerdict {
	let i = 0;
	while (i < args.length && args[i].startsWith("-")) {
		if (args[i] === "--no-pager") i++;
		else if (args[i] === "-C" && i + 1 < args.length) i += 2;
		else return deny(`git option \`${args[i]}\` is not allowed (only --no-pager and -C <dir>)`);
	}
	const sub = args[i];
	if (sub === undefined) return deny("git with no subcommand");
	const rest = args.slice(i + 1);
	if (sub === "branch") {
		const listMode = rest.some((a) => GIT_BRANCH_LIST_MODE.has(a));
		for (const arg of rest) {
			if (arg.startsWith("-")) {
				if (GIT_BRANCH_SHORT.test(arg)) continue;
				if (!GIT_BRANCH_LIST_OPTIONS.has(arg) && !GIT_BRANCH_LIST_MODE.has(arg)) {
					return deny(`\`git branch ${arg}\` can change branches`);
				}
			} else if (!listMode) {
				return deny(`\`git branch ${arg}\` can change branches`);
			}
		}
		return ALLOW;
	}
	const blocked = GIT_READ_ONLY[sub];
	if (!blocked) return deny(`\`git ${sub}\` is not a read-only git subcommand`);
	// Every git subcommand that takes revision or diff options also takes
	// `--output=<file>` (`shortlog`, `rev-list`, `blame` too), so it is blocked for all.
	return checkOptions(`git ${sub}`, rest, [...new Set([...blocked, ...GIT_ALWAYS_BLOCKED])]);
}

/** Decide whether a `bash` command is read-only. Deny by default. */
export function checkReadOnlyCommand(command: string): GuardVerdict {
	const segments = tokenize(command);
	if (typeof segments === "string") return deny(segments);
	if (segments.length === 0) return deny("an empty command");
	for (const [name, ...args] of segments) {
		if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(name)) return deny("a variable assignment before a command");
		if (!Object.hasOwn(READ_ONLY, name)) return deny(`\`${name}\` is not on the read-only command list`);
		const verdict = name === "git" ? checkGit(args) : checkOptions(name, args, READ_ONLY[name]);
		if (!verdict.ok) return verdict;
	}
	return ALLOW;
}

/** The inline extension that blocks every non-read-only `bash` call in a child session. */
export function readOnlyBashGuard(profileName: string): InlineExtension {
	return {
		name: BASH_GUARD_EXTENSION_NAME,
		hidden: true,
		factory: (pi: ExtensionAPI) => {
			pi.on("tool_call", async (event) => {
				if (!isToolCallEventType("bash", event)) return undefined;
				const verdict = checkReadOnlyCommand(event.input.command);
				if (verdict.ok) return undefined;
				return {
					block: true,
					reason: `The ${profileName} profile is read-only: ${verdict.reason}. Use a read-only command (git log/show/diff, ls, cat, grep, find, head, tail, wc).`,
				};
			});
		},
	};
}
