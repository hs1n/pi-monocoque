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
 * - No allowed command may print the environment, which holds API keys: a jq
 *   word with `env` or `$ENV`, `jq -f` and an unquoted brace in a jq command are
 *   blocked, and `/proc/…/environ` is a secret path.
 * - `git` runs only the subcommands in `GIT_READ_ONLY`, with no global option
 *   except `--no-pager` and `-C <dir>`. A `-c key=value` option can make git run
 *   a program, so the guard blocks it.
 *
 * Test runners, linters and build tools are NOT on the list: they run project
 * code, which can write files. A task that must run tests goes to `worker`.
 *
 * The same guard denies reads of the well-known secret paths in
 * `SECRET_PATH_RULES` (secret-paths.ts): each path argument of an allowed
 * command, and the path inputs of the Pi `read`, `grep`, `find` and `ls` tools.
 * That check is a deny list, not a boundary: `grep -r` over a parent folder
 * still reads the files below it.
 */

import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { type ExtensionAPI, type InlineExtension, isToolCallEventType } from "@earendil-works/pi-coding-agent";
import { FIND_BLOCKED_OPTIONS, type GuardVerdict, matchesOption } from "@hs1n/mono-guard-rules";
import { checkGlobFilter, checkSecretToolInput, checkSecretWord } from "./secret-paths.js";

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
	// `-R` writes a 00Tree.html file into each folder; `-H` alone prints to stdout.
	tree: ["-o", "-R"],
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

/** `tail` options that wait for more data and never stop, so a child would run until its limit. */
const TAIL_FOLLOW_OPTIONS: readonly string[] = ["-f", "-F", "--follow"];

function checkTail(args: readonly string[]): GuardVerdict {
	for (const arg of args) {
		const hit = TAIL_FOLLOW_OPTIONS.find((option) => matchesOption(arg, option));
		// BSD tail also follows with the old form `+<n>f` (`tail +1f file`).
		const shown = hit ? `tail ${hit}` : /^\+\S*[fF]/.test(arg) ? `tail ${arg}` : undefined;
		if (shown) return deny(`\`${shown}\` follows the file and never stops; read the file once`);
	}
	return ALLOW;
}
const ALLOW: GuardVerdict = { ok: true };

/** `>&1`, `>&2` and `>/dev/null`: they write no file. */
const HARMLESS_REDIRECT = /^>(?:&[12]|[ \t]*\/dev\/null)(?=$|[ \t\n|;&])/;
// Only space and tab are blanks to bash. `\s` also takes CR, VT, FF and NBSP,
// so `>&1<CR>` would pass as harmless and write a file named `1<CR>`.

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
			else if (c === "\\" && next === "\n") i++;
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
		} else if (c === "{" && words[0] === "jq") {
			// `jq -n {e,x}nv` is `jq -n env xnv` after brace expansion.
			return "an unquoted brace in a jq command; quote the jq filter";
		} else if (c === "(" || c === ")") {
			// `true () (touch x); true` defines `true` as a function, then runs it.
			// A subshell `( … )` and a function body both run their words unchecked.
			return "an unquoted parenthesis (a subshell or a function definition)";
		} else if (c === "{" && !(word === "" && next === "}" && /^$|^[ \t\n|;&]/.test(command.slice(i + 2, i + 3)))) {
			// Bash expands braces after this check: `find . -{delete,print}` runs
			// `find . -delete -print`. Only a standalone `{}` word is literal:
			// `""{},-o,-delete}` expands to `} -o -delete`.
			return "an unquoted brace (bash brace expansion); list each path or option on its own";
		} else if ((c === "*" || c === "?" || c === "[") && word === "") {
			// A glob at the start of a word can expand to a planted file name that
			// is an option, such as `-delete` or `--output=x`. `./*` cannot.
			return "a glob at the start of a word; start it with ./ (for example ./*.md)";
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

/**
 * `env` and `$ENV` in a jq program print the environment, which holds API keys.
 * Every word is checked, not only the filter: an option value can push the
 * filter to a later word, and a string interpolation (`"\(env)"`) is code.
 * `.env`, `.config.env`, `."env"` and `$env` are kept. `..env` and `//env` are not.
 */
const JQ_ENVIRONMENT = /(?<!(?<!\.)\.)(?<![\w$"])env(?!\w)|(?<!(?<!\.)\.)(?<![\w"])ENV(?!\w)/;

function checkJq(args: readonly string[]): GuardVerdict {
	for (const arg of args) {
		if (arg.startsWith("-") && !arg.startsWith("--") && /^-[A-Za-z]*f/.test(arg)) {
			return deny("`jq -f` reads the jq program from a file that the guard cannot check");
		}
		if (matchesOption(arg, "--from-file")) {
			return deny("`jq --from-file` reads the jq program from a file that the guard cannot check");
		}
		if (JQ_ENVIRONMENT.test(arg)) {
			return deny(
				'`jq` with `env` or `$ENV` can print the environment, which holds API keys. To read a key named env, write `.env` or `."env"`, or pipe the file in with `cat`',
			);
		}
	}
	return ALLOW;
}

/** Decide whether a `bash` command is read-only. Deny by default. */
export function checkReadOnlyCommand(command: string): GuardVerdict {
	const segments = tokenize(command);
	if (typeof segments === "string") return deny(segments);
	if (segments.length === 0) return deny("an empty command");
	for (const [name, ...args] of segments) {
		if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(name)) return deny("a variable assignment before a command");
		if (!Object.hasOwn(READ_ONLY, name)) return deny(`\`${name}\` is not on the read-only command list`);
		const verdict =
			name === "git"
				? checkGit(args)
				: name === "jq"
					? checkJq(args)
					: name === "tail"
						? checkTail(args)
						: checkOptions(name, args, READ_ONLY[name]);
		if (!verdict.ok) return verdict;
	}
	return ALLOW;
}

/** Commands that read no file: each word is text, not a path. */
const NO_PATH_ARGS = new Set(["echo", "printf", "tr", "basename", "dirname", "which", "pwd", "true"]);
/** Commands whose first operand is a pattern or a filter, unless an option gives it. */
const PATTERN_FIRST = new Set(["grep", "egrep", "fgrep", "rg", "jq"]);
/** True when an option gives the pattern or filter, so the first operand is a path. jq's `-e` is an exit-status flag. */
function givesPattern(name: string, arg: string): boolean {
	if (name === "jq") return /^-[A-Za-z]*f/.test(arg) || matchesOption(arg, "--from-file");
	return /^-[A-Za-z]*[ef]/.test(arg) || ["--regexp", "--file", "--files"].some((o) => matchesOption(arg, o));
}
/** Options whose value is a file-name filter or search text, not a path to open. */
const TEXT_VALUE_OPTIONS = ["--exclude", "--exclude-dir", "--include", "--exclude-from"];
/**
 * git options whose value is the next word and is search text or a count, not a
 * path. The set is per subcommand: `-n` takes a count in `git log`, but it is a
 * flag in `git grep` and `git blame`, and `git blame -S` names a file.
 */
const GIT_LOG_VALUE_OPTIONS: ReadonlySet<string> = new Set([
	"-S",
	"-G",
	"--grep",
	"--author",
	"--committer",
	"-n",
	"--max-count",
	"--skip",
]);
const GIT_VALUE_OPTIONS: Readonly<Record<string, ReadonlySet<string>>> = {
	log: GIT_LOG_VALUE_OPTIONS,
	show: GIT_LOG_VALUE_OPTIONS,
	diff: GIT_LOG_VALUE_OPTIONS,
	"rev-list": GIT_LOG_VALUE_OPTIONS,
	shortlog: GIT_LOG_VALUE_OPTIONS,
	grep: new Set(["-A", "-B", "-C", "-m", "--max-count", "--max-depth", "--threads"]),
	blame: new Set(["-L", "--ignore-rev"]),
};
/**
 * git `--option=value` forms whose value is search text, a file-name filter or
 * a ref glob: the guard does not check it as a path, and does not expand it.
 * `--exclude-from=<file>` opens a file, so it is not in the list.
 */
const GIT_TEXT_EQ_OPTIONS = /^--(?:grep|author|committer|exclude|branches|tags|remotes|glob)=/;
/** Short options of `grep` and `rg` whose value is the next word. */
const VALUE_OPTIONS: Readonly<Record<string, ReadonlySet<string>>> = {
	grep: new Set(["-A", "-B", "-C", "-m", "-d", "-D"]),
	egrep: new Set(["-A", "-B", "-C", "-m", "-d", "-D"]),
	fgrep: new Set(["-A", "-B", "-C", "-m", "-d", "-D"]),
	rg: new Set(["-A", "-B", "-C", "-m", "-t", "-T", "-j", "-M", "-r", "-E"]),
};
/** `rg` options whose value is a glob filter. */
const RG_GLOB_OPTIONS = new Set(["-g", "--glob", "--iglob"]);
/** Most working folders the `cd` tracking keeps; a command that needs more is denied. */
const CWD_LIMIT = 16;
/** A `cd` or `git -C` folder the guard cannot track: bash expands it. */
const UNTRACKABLE_DIR = /[*?[{]/;

function untrackable(dir: string): GuardVerdict {
	return deny(`\`${dir}\` is a folder pattern that the secret-path check cannot follow; name the folder`);
}

function expandHome(word: string): string {
	return word === "~" ? homedir() : word.startsWith("~/") ? join(homedir(), word.slice(2)) : word;
}

/**
 * The path-like parts of an option word: the value after `=`, and an attached
 * short-option value that looks like a path (`-f/x`, `-f~/x`, `-f.env`).
 */
function optionValue(arg: string): string | undefined {
	const eq = arg.indexOf("=");
	if (eq > 0) return arg.slice(eq + 1);
	if (!arg.startsWith("--") && arg.length > 2) {
		const rest = arg.slice(2);
		if (rest.includes("/") || rest.startsWith("~") || rest.startsWith(".")) return rest;
	}
	return undefined;
}

/** The words of one segment that bash may open as paths, and the glob filters among them. */
function pathWords(name: string, args: readonly string[]): { paths: string[]; globs: string[] } {
	const paths: string[] = [];
	const globs: string[] = [];
	if (NO_PATH_ARGS.has(name)) return { paths, globs };
	if (name === "find") {
		let i = 0;
		while (i < args.length && /^-(?:[HLP]|O\d*)$/.test(args[i])) i++;
		if (args[i] === "-D") i += 2;
		for (; i < args.length && !/^[-(!]/.test(args[i]); i++) paths.push(args[i]);
		return { paths, globs };
	}
	const patternFirst = PATTERN_FIRST.has(name) || (name === "git" && args[0] === "grep");
	let patternSlot = patternFirst && !args.some((a) => a.startsWith("-") && a !== "--" && givesPattern(name, a));
	const gitSub = name === "git" ? args[0] : undefined;
	const valueOptions = gitSub !== undefined ? GIT_VALUE_OPTIONS[gitSub] : VALUE_OPTIONS[name];
	let endOfOptions = false;
	for (let i = name === "git" && args[0] === "grep" ? 1 : 0; i < args.length; i++) {
		const arg = args[i];
		if (!endOfOptions && arg === "--") {
			endOfOptions = true;
			continue;
		}
		if (!endOfOptions && arg.startsWith("-") && arg !== "-") {
			if (name === "rg" && RG_GLOB_OPTIONS.has(arg) && i + 1 < args.length) {
				globs.push(args[++i]);
				continue;
			}
			if (name === "rg" && /^--i?glob=/.test(arg)) {
				globs.push(arg.slice(arg.indexOf("=") + 1));
				continue;
			}
			// `-e PATTERN` (also at the end of a cluster, `-rne`): the next word is a pattern.
			const patternOption =
				patternFirst &&
				name !== "jq" &&
				(/^-[A-Za-z]*e$/.test(arg) || (matchesOption(arg, "--regexp") && !arg.includes("=")));
			if (valueOptions?.has(arg) || patternOption) {
				i++;
				continue;
			}
			// jq `--arg name value` and `--argjson name value`: two words of text.
			if (name === "jq" && (arg === "--arg" || arg === "--argjson")) {
				i += 2;
				continue;
			}
			// A git `--option=value` value can name a file (`blame --contents=<file>`):
			// check each one, except the values in `GIT_TEXT_EQ_OPTIONS`. Other git
			// option values are revisions or formats; a path is an operand.
			// A short option has no `=` form: `-S=.env` and `-Gkey=.env` are search text.
			if (name === "git") {
				if (arg.startsWith("--")) {
					const eq = arg.indexOf("=");
					if (eq > 0 && !GIT_TEXT_EQ_OPTIONS.test(arg)) paths.push(arg.slice(eq + 1));
				} else if (gitSub === "grep" && /^-[A-Za-z]*f./.test(arg)) {
					// `git grep -f<file>` reads its patterns from a file.
					paths.push(arg.slice(arg.indexOf("f") + 1));
				} else if (gitSub === "blame" && /^-[A-Za-z]*S./.test(arg)) {
					// `git blame -S<file>` reads its revisions from a file.
					paths.push(arg.slice(arg.indexOf("S") + 1));
				} else if (gitSub !== "blame" && /^-L.*:/.test(arg)) {
					// `git log -L<range>:<file>` names a file after a colon.
					paths.push(arg.slice(arg.indexOf(":") + 1), arg.slice(arg.lastIndexOf(":") + 1));
				}
				continue;
			}
			if (TEXT_VALUE_OPTIONS.some((o) => matchesOption(arg, o))) continue;
			const value = optionValue(arg);
			if (value !== undefined) paths.push(value);
			continue;
		}
		if (patternSlot) {
			patternSlot = false;
			if (name === "jq" || (!arg.includes("/") && !arg.startsWith("~"))) continue;
		}
		paths.push(arg);
		// `git show HEAD:.env` and `git show :0:.env` name a path after a colon.
		if (name === "git" && arg.includes(":")) {
			paths.push(arg.slice(arg.indexOf(":") + 1), arg.slice(arg.lastIndexOf(":") + 1));
		}
	}
	return { paths, globs };
}

/**
 * Deny a command whose path argument is a well-known secret path. Run it after
 * `checkReadOnlyCommand`, which already blocks `$HOME` and every other
 * expansion. The guard follows `cd` across segments: it keeps each folder a
 * `cd` can lead to, because it does not see which segments run.
 */
export function checkSecretCommand(command: string, cwd: string): GuardVerdict {
	const segments = tokenize(command);
	if (typeof segments === "string") return deny(segments);
	let cwds = [cwd];
	for (const [name, ...rest] of segments) {
		let args = rest;
		let segmentCwds = cwds;
		if (name === "git") {
			let i = 0;
			while (i < args.length && args[i].startsWith("-")) {
				if (args[i] === "-C" && i + 1 < args.length) {
					const dir = args[i + 1];
					if (UNTRACKABLE_DIR.test(dir)) return untrackable(dir);
					const verdict = checkSecretWord(dir, segmentCwds);
					if (!verdict.ok) return verdict;
					segmentCwds = segmentCwds.map((c) => resolve(c, expandHome(dir)));
					i += 2;
				} else i++;
			}
			args = args.slice(i);
		}
		if (name === "cd") {
			const target = args.find((a) => a !== "--" && !/^-[LPe@]+$/.test(a));
			if (target === "-") continue;
			const dir = target ?? "~";
			if (UNTRACKABLE_DIR.test(dir)) return untrackable(dir);
			const verdict = checkSecretWord(dir, cwds);
			if (!verdict.ok) return verdict;
			const next = cwds.map((c) => resolve(c, expandHome(dir)));
			cwds = [...new Set([...cwds, ...next])];
			if (cwds.length > CWD_LIMIT) return deny("too many `cd` folders for the secret-path check to follow");
			continue;
		}
		const { paths, globs } = pathWords(name, args);
		for (const word of paths) {
			const verdict = checkSecretWord(word, segmentCwds);
			if (!verdict.ok) return verdict;
		}
		for (const glob of globs) {
			const verdict = checkGlobFilter(glob);
			if (!verdict.ok) return verdict;
		}
	}
	return ALLOW;
}

/**
 * The inline extension of a read-only child session. It blocks every
 * non-read-only `bash` call, and every `bash`, `read`, `grep`, `find` or `ls`
 * call that names a well-known secret path. `cwd` is the child's working folder.
 */
export function readOnlyBashGuard(profileName: string, cwd: string = process.cwd()): InlineExtension {
	const secretBlock = (reason: string) => ({
		block: true,
		reason: `The ${profileName} profile blocked this call: ${reason}.`,
	});
	return {
		name: BASH_GUARD_EXTENSION_NAME,
		hidden: true,
		factory: (pi: ExtensionAPI) => {
			pi.on("tool_call", async (event) => {
				if (!isToolCallEventType("bash", event)) {
					const verdict = checkSecretToolInput(
						event.toolName,
						event.input as unknown as Record<string, unknown>,
						cwd,
					);
					return verdict && !verdict.ok ? secretBlock(verdict.reason) : undefined;
				}
				const verdict = checkReadOnlyCommand(event.input.command);
				if (!verdict.ok) {
					return {
						block: true,
						reason: `The ${profileName} profile is read-only: ${verdict.reason}. Use a read-only command (git log/show/diff, ls, cat, grep, find, head, tail, wc).`,
					};
				}
				const secret = checkSecretCommand(event.input.command, cwd);
				return secret.ok ? undefined : secretBlock(secret.reason);
			});
		},
	};
}
