/**
 * worker-guard — block the few `worker` operations that cannot be undone or
 * that reach outside the project.
 *
 * `worker` has a full `bash`, `edit` and `write`. The profile prompt asks it to
 * stay in the project, but a request is not a control. This guard is the
 * control: an inline extension in the child session that blocks a call before
 * it runs. Unlike the scout guard (bash-guard.ts) it is a DENY list: a command
 * that matches no rule runs. The rules:
 *
 * - git: `push`; `reset --hard`; `clean -f` / `--force`; `checkout` or
 *   `restore` of the whole tree (`.`, `:/`, `*`), and `checkout -f`; any
 *   `-c` or `--config-env` global option for `alias.*`, `include.*`,
 *   `includeIf.*` or `core.hooksPath`. Global options (`-C dir`, `--git-dir`…)
 *   are skipped first, so `git -C x push` is still a push.
 * - `sudo`, `doas`, `su`, `pkexec`.
 * - A recursive `rm` of `/`, `~`, the project root, a path above or outside
 *   the root, a path with a `..` segment, a bare wildcard in the root (or
 *   above it), or a path the guard cannot resolve (`$VAR`, `$(…)`).
 * - A pipe into a shell (`curl … | sh`) or into `eval` / `source`; a shell or
 *   `source` with a process substitution (`bash <(curl …)`); `eval` or
 *   `sh -c` whose script is not a plain string.
 * - An output redirect, or a `tee` file, outside the project. `/dev/null`,
 *   `/dev/stdout`, `/dev/stderr`, `/dev/tty`, `/dev/fd/<n>` and the system temp
 *   folder are allowed.
 * - `xargs` that runs `rm`, `git`, a shell or a privilege command, and a
 *   `find -exec` / `-execdir` / `-ok` / `-okdir` action whose command the rules
 *   block.
 * - `edit` or `write` of a path outside the project root.
 *
 * Commands inside `$(…)`, backticks, `<(…)`, `( … )` groups, `sh -c '…'` and
 * `eval '…'` are checked by the same rules. `cd` is followed, so a relative
 * path resolves from the folder the shell is in at that point. A command that
 * the guard cannot parse is blocked: the default for doubt is deny.
 *
 * The project root is the nearest folder at or above the child's `cwd` that
 * has `.git`, else `cwd`. Paths resolve through symlinks (realpath of the
 * deepest folder that exists), so a symlink cannot lead out of the root.
 *
 * `"workerGuard": false` in models.json turns the guard off.
 */

import { existsSync, lstatSync, readlinkSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { type ExtensionAPI, type InlineExtension, isToolCallEventType } from "@earendil-works/pi-coding-agent";
import type { GuardVerdict } from "./bash-guard.js";

export const WORKER_GUARD_EXTENSION_NAME = "mono-subagent-worker-guard";

const deny = (reason: string): GuardVerdict => ({ ok: false, reason });
const ALLOW: GuardVerdict = { ok: true };

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

/** True when `path` itself exists, even as a broken symlink. */
function entryExists(path: string): boolean {
	try {
		lstatSync(path);
		return true;
	} catch {
		return false;
	}
}

/**
 * `resolve(base, p)`, then the realpath of the deepest part that exists, with
 * the rest joined back. A file that does not exist yet still resolves through
 * a symlinked parent folder. A broken symlink is followed by its link target,
 * so a write through it cannot land outside the root.
 */
export function resolveReal(base: string, p: string, depth = 0): string {
	const absolute = resolve(base, p);
	if (depth > 40) return absolute;
	let existing = absolute;
	const rest: string[] = [];
	while (!entryExists(existing)) {
		const parent = dirname(existing);
		if (parent === existing) return absolute;
		rest.unshift(existing.slice(parent.length).replace(/^[/\\]/, ""));
		existing = parent;
	}
	try {
		return join(realpathSync(existing), ...rest);
	} catch {
		try {
			if (lstatSync(existing).isSymbolicLink()) {
				const target = readlinkSync(existing);
				return join(resolveReal(dirname(existing), target, depth + 1), ...rest);
			}
		} catch {
			// fall through to the absolute path
		}
		return absolute;
	}
}

/** True when `p` is `root` or inside it. Both must be absolute and resolved. */
export function isInside(root: string, p: string): boolean {
	const rel = relative(root, p);
	return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** The nearest folder at or above `cwd` that has `.git`, else `cwd`. Realpath. */
export function findProjectRoot(cwd: string): string {
	const start = resolveReal(cwd, ".");
	let dir = start;
	for (;;) {
		if (existsSync(join(dir, ".git"))) return dir;
		const parent = dirname(dir);
		if (parent === dir) return start;
		dir = parent;
	}
}

/** `~` and `~/x` → the home folder. Other words are returned unchanged. */
function expandHome(p: string): string {
	if (p === "~") return homedir();
	if (p.startsWith("~/")) return join(homedir(), p.slice(2));
	return p;
}

/** True when an unquoted word is a tilde expansion of another user (`~name`), which the guard cannot resolve. */
function unknownTilde(word: Word): boolean {
	return !word.quoted && word.text.startsWith("~") && word.text !== "~" && !word.text.startsWith("~/");
}

/** Folders a redirect may write to although they are outside the project. */
const SAFE_WRITE_PATHS = ["/dev/null", "/dev/stdout", "/dev/stderr", "/dev/tty"];

function isSafeWriteTarget(p: string): boolean {
	if (!isAbsolute(p)) return false;
	if (SAFE_WRITE_PATHS.includes(p) || /^\/dev\/fd\/\d+$/.test(p)) return true;
	const tmp = resolveReal("/", tmpdir());
	return isInside(tmp, resolveReal("/", p));
}

// ---------------------------------------------------------------------------
// Tokenizer
// ---------------------------------------------------------------------------

/** One shell word. `dynamic`: the shell expands it at run time (`$VAR`, `$(…)`). */
interface Word {
	text: string;
	dynamic: boolean;
	/** True when any part of the word was quoted or escaped. */
	quoted: boolean;
	/** True when the word holds a process substitution `<(…)` / `>(…)`. */
	procSub: boolean;
	/** True when the word holds an unquoted `*`, `?` or `[`. */
	glob: boolean;
}

interface Redirect {
	/** `>`, `>>`, `>|`, `&>`, `&>>`, `<`, `<<<`, `>&`, `<&`. */
	op: string;
	target: Word;
}

interface SimpleCommand {
	words: Word[];
	redirects: Redirect[];
	/** True when a `|` feeds this command's stdin. */
	pipedInto: boolean;
	/** The bodies of the heredocs that feed this command's stdin. */
	heredocs: string[];
}

interface Parsed {
	commands: SimpleCommand[];
	/** Scripts the shell runs on its own: `$(…)`, backticks, `<(…)`, `( … )`, heredoc substitutions. */
	nested: string[];
}

class ParseError extends Error {}

/** Index of the `)` that closes the `(` before `start`. Quotes and nested parens respected. */
function findClosingParen(s: string, start: number): number {
	let depth = 1;
	let quote: "'" | '"' | null = null;
	for (let i = start; i < s.length; i++) {
		const c = s[i];
		if (quote) {
			if (c === "\\" && quote === '"') i++;
			else if (c === quote) quote = null;
			continue;
		}
		if (c === "\\") i++;
		else if (c === "'" || c === '"') quote = c;
		else if (c === "(") depth++;
		else if (c === ")" && --depth === 0) return i;
	}
	throw new ParseError("an unclosed `(`");
}

function findClosingBacktick(s: string, start: number): number {
	for (let i = start; i < s.length; i++) {
		if (s[i] === "\\") i++;
		else if (s[i] === "`") return i;
	}
	throw new ParseError("an unclosed backtick");
}

/** Every `$(…)` and backtick body in `text` (a heredoc body or a `${…}` body). */
function substitutionsIn(text: string): string[] {
	const found: string[] = [];
	for (let i = 0; i < text.length; i++) {
		if (text[i] === "\\") i++;
		else if (text[i] === "$" && text[i + 1] === "(") {
			const end = findClosingParen(text, i + 2);
			found.push(text.slice(i + 2, end));
			i = end;
		} else if (text[i] === "`") {
			const end = findClosingBacktick(text, i + 1);
			found.push(text.slice(i + 1, end));
			i = end;
		}
	}
	return found;
}

/** The one-character escapes of an ANSI-C quoted string `$'…'`. */
const ANSI_C_ESCAPES: Readonly<Record<string, string>> = {
	n: "\n",
	t: "\t",
	r: "\r",
	a: "\x07",
	b: "\b",
	e: "\x1b",
	E: "\x1b",
	f: "\f",
	v: "\v",
	"\\": "\\",
	"'": "'",
	'"': '"',
	"?": "?",
};

const OPERATOR_CHARS = new Set(["|", "&", ";", "\n", "(", ")", "<", ">"]);
const SPACE = new Set([" ", "\t", "\r"]);

/** Split a command line into simple commands. Throws ParseError on shell syntax it does not follow. */
function parse(command: string): Parsed {
	const commands: SimpleCommand[] = [];
	const nested: string[] = [];
	const heredocs: Array<{ delimiter: string; quoted: boolean; stripTabs: boolean; owner: SimpleCommand }> = [];
	const newCommand = (pipedInto: boolean): SimpleCommand => ({ words: [], redirects: [], pipedInto, heredocs: [] });
	let current = newCommand(false);
	let i = 0;
	const s = command;

	const endCommand = (pipedNext: boolean) => {
		if (current.words.length > 0 || current.redirects.length > 0) commands.push(current);
		else if (pipedNext || current.pipedInto) throw new ParseError("an empty command in a pipeline");
		current = newCommand(pipedNext);
	};

	/** Read one word from `i`. Returns undefined at an operator, a space or the end. */
	const readWord = (): Word | undefined => {
		const word: Word = { text: "", dynamic: false, quoted: false, procSub: false, glob: false };
		let started = false;
		while (i < s.length) {
			const c = s[i];
			const next = s[i + 1];
			if (SPACE.has(c)) break;
			if ((c === "<" || c === ">") && next === "(") {
				const end = findClosingParen(s, i + 2);
				nested.push(s.slice(i + 2, end));
				word.text += "/dev/fd/63";
				word.dynamic = true;
				word.procSub = true;
				started = true;
				i = end + 1;
				continue;
			}
			if (OPERATOR_CHARS.has(c)) break;
			started = true;
			if (c === "\\" || c === "'" || c === '"') word.quoted = true;
			if (c === "\\") {
				if (next === "\n") i += 2;
				else {
					word.text += next ?? "";
					i += 2;
				}
			} else if (c === "'") {
				const end = s.indexOf("'", i + 1);
				if (end < 0) throw new ParseError("an unclosed quote");
				word.text += s.slice(i + 1, end);
				i = end + 1;
			} else if (c === '"') {
				i++;
				for (;;) {
					if (i >= s.length) throw new ParseError("an unclosed quote");
					const d = s[i];
					if (d === '"') {
						i++;
						break;
					}
					if (d === "\\" && i + 1 < s.length) {
						word.text += s[i + 1];
						i += 2;
					} else if (d === "$" || d === "`") {
						i = readDollarOrBacktick(word, true);
					} else {
						word.text += d;
						i++;
					}
				}
			} else if (c === "$" || c === "`") {
				i = readDollarOrBacktick(word, false);
			} else {
				if (c === "*" || c === "?" || c === "[") word.glob = true;
				word.text += c;
				i++;
			}
		}
		return started ? word : undefined;
	};

	/** At a `$` or a backtick: record a substitution or a variable, mark the word dynamic. Returns the new index. */
	const readDollarOrBacktick = (word: Word, inDoubleQuotes: boolean): number => {
		const c = s[i];
		const next = s[i + 1];
		if (c === "$" && next === "'" && !inDoubleQuotes) return readAnsiCQuote(word);
		// `$"…"` is a double-quoted string (translated by locale): the `$` is not part of the word.
		if (c === "$" && next === '"' && !inDoubleQuotes) return i + 1;
		if (c === "`") {
			const end = findClosingBacktick(s, i + 1);
			nested.push(s.slice(i + 1, end));
			word.dynamic = true;
			word.text += "$CMD";
			return end + 1;
		}
		if (next === "(") {
			const end = findClosingParen(s, i + 2);
			const body = s.slice(i + 2, end);
			// `$((…))` is arithmetic: check its inner text for substitutions only.
			if (body.startsWith("(") && body.endsWith(")")) nested.push(...substitutionsIn(body));
			else nested.push(body);
			word.dynamic = true;
			word.text += "$CMD";
			return end + 1;
		}
		if (next === "{") {
			const end = s.indexOf("}", i + 2);
			if (end < 0) throw new ParseError("an unclosed `${`");
			nested.push(...substitutionsIn(s.slice(i + 2, end)));
			word.dynamic = true;
			word.text += "$VAR";
			return end + 1;
		}
		if (next !== undefined && /[A-Za-z0-9_@*#?$!-]/.test(next)) {
			let j = i + 1;
			if (/[A-Za-z_]/.test(next)) while (j < s.length && /[A-Za-z0-9_]/.test(s[j])) j++;
			else j++;
			word.dynamic = true;
			word.text += "$VAR";
			return j;
		}
		word.text += "$";
		return i + 1;
	};

	/**
	 * At `$'`: read an ANSI-C quoted string and decode its escapes, the way bash
	 * does, so `$'git' push` is seen as `git push`. An escape the guard does not
	 * decode makes the word dynamic. Returns the index after the closing quote.
	 */
	const readAnsiCQuote = (word: Word): number => {
		let j = i + 2;
		word.quoted = true;
		for (;;) {
			if (j >= s.length) throw new ParseError("an unclosed quote");
			const d = s[j];
			if (d === "'") return j + 1;
			if (d !== "\\") {
				word.text += d;
				j++;
				continue;
			}
			const rest = s.slice(j + 1);
			const simple = ANSI_C_ESCAPES[rest[0] ?? ""];
			const hex = /^x([0-9A-Fa-f]{1,2})/.exec(rest);
			const octal = /^[0-7]{1,3}/.exec(rest);
			const unicode = /^u([0-9A-Fa-f]{1,4})|^U([0-9A-Fa-f]{1,8})/.exec(rest);
			if (simple !== undefined) {
				word.text += simple;
				j += 2;
			} else if (hex) {
				word.text += String.fromCharCode(Number.parseInt(hex[1], 16));
				j += 1 + hex[0].length;
			} else if (octal) {
				word.text += String.fromCharCode(Number.parseInt(octal[0], 8) & 0xff);
				j += 1 + octal[0].length;
			} else if (unicode) {
				const code = Number.parseInt(unicode[1] ?? unicode[2], 16);
				if (code > 0x10ffff) word.dynamic = true;
				else word.text += String.fromCodePoint(code);
				j += 1 + unicode[0].length;
			} else {
				// `\cX` and other escapes: the guard does not decode them.
				word.dynamic = true;
				word.text += s.slice(j, j + 2);
				j += 2;
			}
		}
	};

	/** Skip the bodies of pending heredocs; `i` is just past a newline. */
	const readHeredocBodies = () => {
		for (const doc of heredocs) {
			const lines: string[] = [];
			for (;;) {
				if (i >= s.length) throw new ParseError(`a heredoc with no \`${doc.delimiter}\` line`);
				const nl = s.indexOf("\n", i);
				const end = nl < 0 ? s.length : nl;
				const raw = s.slice(i, end);
				i = nl < 0 ? s.length : nl + 1;
				const line = doc.stripTabs ? raw.replace(/^\t+/, "") : raw;
				if (line === doc.delimiter) break;
				lines.push(line);
			}
			const body = lines.join("\n");
			doc.owner.heredocs.push(body);
			if (!doc.quoted) nested.push(...substitutionsIn(body));
		}
		heredocs.length = 0;
	};

	const skipSpaces = () => {
		while (i < s.length && SPACE.has(s[i])) i++;
	};

	while (i < s.length) {
		skipSpaces();
		if (i >= s.length) break;
		const c = s[i];
		const next = s[i + 1];

		// A comment runs to the end of the line.
		if (c === "#" && current.words.length === 0) {
			const nl = s.indexOf("\n", i);
			i = nl < 0 ? s.length : nl;
			continue;
		}
		if (c === "\n") {
			i++;
			endCommand(false);
			readHeredocBodies();
			continue;
		}
		if (c === ";") {
			if (next === ";") throw new ParseError("`;;` (case)");
			i++;
			endCommand(false);
			continue;
		}
		if (c === "|") {
			if (next === "|") {
				i += 2;
				endCommand(false);
			} else {
				i += next === "&" ? 2 : 1;
				endCommand(true);
			}
			continue;
		}
		if (c === "&" && next === "&") {
			i += 2;
			endCommand(false);
			continue;
		}
		if (c === "(") {
			if (current.words.length > 0) throw new ParseError("`(` after a word (a function definition?)");
			const end = findClosingParen(s, i + 1);
			nested.push(s.slice(i + 1, end));
			i = end + 1;
			continue;
		}
		if (c === ")") throw new ParseError("an unmatched `)`");

		// A process substitution `<(…)` / `>(…)` is a word, not a redirect.
		if ((c === "<" || c === ">") && next === "(") {
			const word = readWord();
			if (word) current.words.push(word);
			continue;
		}
		// Redirects, with an optional fd number before them.
		const redirect = /^(\d*)(&>>|&>|>>|>\||>&|<<<|<<-|<<|<&|<>|>|<)/.exec(s.slice(i));
		if (redirect) {
			const op = redirect[2];
			i += redirect[0].length;
			skipSpaces();
			if (op === "<<" || op === "<<-") {
				const target = readWord();
				if (!target) throw new ParseError("a heredoc with no delimiter");
				heredocs.push({ delimiter: target.text, quoted: target.quoted, stripTabs: op === "<<-", owner: current });
				continue;
			}
			const target = readWord();
			if (!target) throw new ParseError(`\`${op}\` with no target`);
			current.redirects.push({ op, target });
			continue;
		}
		if (c === "&") {
			// A background job ends the command, like `;`.
			i++;
			endCommand(false);
			continue;
		}
		const word = readWord();
		if (!word) throw new ParseError(`an unexpected \`${c}\``);
		current.words.push(word);
	}
	if (heredocs.length > 0) throw new ParseError(`a heredoc with no \`${heredocs[0].delimiter}\` line`);
	endCommand(false);
	return { commands, nested };
}

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "mksh", "fish", "busybox"]);
const PRIVILEGE = new Set(["sudo", "doas", "su", "pkexec"]);
/** Words before the real command that the guard looks through. */
const KEYWORDS = new Set(["if", "then", "elif", "else", "do", "while", "until", "!", "{", "}", "time"]);
const CLOSING = new Set(["fi", "done", "}", "esac"]);

function basename(word: string): string {
	const index = word.lastIndexOf("/");
	return index >= 0 ? word.slice(index + 1) : word;
}

/** True when `arg` is the short option `-<letter>` or a cluster of short options with that letter. */
function hasShortFlag(arg: string, letter: string): boolean {
	return /^-[A-Za-z]+$/.test(arg) && arg.includes(letter);
}

interface ShellState {
	root: string;
	/** The folder the shell is in; undefined after a `cd` the guard cannot follow. */
	cwd: string | undefined;
	depth: number;
}

const MAX_DEPTH = 8;

/** Skip `VAR=value` words and the wrappers that run the next word as a command. */
function unwrap(words: Word[]): Word[] {
	let rest = words;
	for (;;) {
		while (rest.length > 0 && (KEYWORDS.has(rest[0].text) || CLOSING.has(rest[0].text))) rest = rest.slice(1);
		while (rest.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[0].text)) rest = rest.slice(1);
		if (rest.length === 0) return rest;
		const name = basename(rest[0].text);
		if (name === "command" || name === "builtin" || name === "exec" || name === "nohup" || name === "setsid") {
			rest = rest.slice(1);
			while (rest.length > 0 && rest[0].text.startsWith("-")) rest = rest.slice(1);
		} else if (name === "env") {
			rest = rest.slice(1);
			while (rest.length > 0 && (rest[0].text.startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[0].text))) {
				rest = rest.slice(rest[0].text === "-u" || rest[0].text === "-C" ? 2 : 1);
			}
		} else if (name === "nice" || name === "ionice" || name === "stdbuf") {
			rest = rest.slice(1);
			while (rest.length > 0 && rest[0].text.startsWith("-")) {
				rest = rest.slice(/^-[nc]$/.test(rest[0].text) ? 2 : 1);
			}
		} else if (name === "timeout") {
			rest = rest.slice(1);
			while (rest.length > 0 && rest[0].text.startsWith("-")) {
				rest = rest.slice(/^-[sk]$/.test(rest[0].text) ? 2 : 1);
			}
			rest = rest.slice(1); // the duration
		} else {
			return rest;
		}
	}
}

/**
 * git config keys that can make git run a command or another git subcommand:
 * an alias (`alias.p = push`), an included config file that can hold one, and
 * the hooks folder (a hook runs on commit). Checked in `git -c`, `git config`
 * and the `GIT_CONFIG_*` environment variables.
 */
const RISKY_GIT_CONFIG_KEY = /^(alias\.|include\.|includeif\.|core\.hookspath(=|$))/i;

/** True when a `git config` call writes. A read names `--get…`, `--list` or a read subcommand. */
function gitConfigWrites(args: readonly string[]): boolean {
	const READS = new Set(["--get", "--get-all", "--get-regexp", "--get-urlmatch", "-l", "--list", "get", "list"]);
	if (args.some((a) => READS.has(a))) return false;
	// `git config <name>` with one operand reads; `git config <name> <value>` writes.
	const operands = args.filter((a) => !a.startsWith("-"));
	const subcommands = new Set(["set", "unset", "rename-section", "remove-section", "edit"]);
	return (
		subcommands.has(operands[0] ?? "") ||
		operands.length >= 2 ||
		args.some((a) => /^--(add|unset|replace-all|rename-section|remove-section|edit)$/.test(a) || a === "-e")
	);
}

/** git global options that take the next word as their value. */
const GIT_OPTIONS_WITH_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--super-prefix"]);
/** Pathspecs that name the whole working tree. */
const WHOLE_TREE = new Set([".", "./", ":/", ":/.", ":/*", "*", ":(top)", ":(top)."]);

function checkGit(args: Word[]): GuardVerdict {
	let i = 0;
	while (i < args.length && args[i].text.startsWith("-")) {
		const arg = args[i];
		// `-c key=value`, `-ckey=value`, `--config-env key=env` and `--config-env=key=env`.
		let opt: string | undefined;
		let value: Word | undefined;
		let next = i + 1;
		if (arg.text === "-c" || arg.text === "--config-env") {
			opt = arg.text;
			value = args[i + 1];
			next = i + 2;
		} else if (/^-c[^-]/.test(arg.text)) {
			opt = "-c";
			value = { ...arg, text: arg.text.slice(2) };
		} else if (arg.text.startsWith("--config-env=")) {
			opt = "--config-env";
			value = { ...arg, text: arg.text.slice("--config-env=".length) };
		}
		if (opt) {
			if (!value || value.dynamic) return deny(`\`git ${opt}\` with a value the guard cannot read`);
			const key = value.text.split("=")[0];
			if (RISKY_GIT_CONFIG_KEY.test(key)) {
				return deny(`\`git ${opt} ${key}\` can make git run any command`);
			}
			i = next;
			continue;
		}
		i += GIT_OPTIONS_WITH_VALUE.has(arg.text) ? 2 : 1;
	}
	const sub = args[i];
	if (!sub) return ALLOW;
	if (sub.dynamic) return deny("a git subcommand the guard cannot read");
	const rest = args.slice(i + 1).map((w) => w.text);
	switch (sub.text) {
		case "push":
			return deny("`git push` publishes commits; the parent session pushes, not a worker");
		case "config": {
			const key = args.slice(i + 1).find((w) => RISKY_GIT_CONFIG_KEY.test(w.text));
			if (key && gitConfigWrites(rest)) {
				return deny(`\`git config ${key.text}\` can make git run any command (an alias can be \`push\`)`);
			}
			if (args.slice(i + 1).some((w) => w.dynamic) && gitConfigWrites(rest)) {
				return deny("a `git config` write the guard cannot read");
			}
			return ALLOW;
		}
		case "reset":
			return rest.includes("--hard") ? deny("`git reset --hard` discards uncommitted work") : ALLOW;
		case "clean":
			return rest.some((a) => a === "--force" || hasShortFlag(a, "f"))
				? deny("`git clean -f` deletes untracked files")
				: ALLOW;
		case "checkout":
		case "restore": {
			if (sub.text === "checkout" && rest.some((a) => a === "--force" || a === "-f")) {
				return deny("`git checkout -f` discards uncommitted work");
			}
			const whole = rest.find((a) => WHOLE_TREE.has(a));
			return whole !== undefined
				? deny(`\`git ${sub.text} ${whole}\` discards uncommitted work in the whole tree`)
				: ALLOW;
		}
		default:
			return ALLOW;
	}
}

function checkRecursiveRm(args: Word[], state: ShellState): GuardVerdict {
	let operandsOnly = false;
	let recursive = false;
	const operands: Word[] = [];
	for (const arg of args) {
		if (!operandsOnly && arg.text === "--") operandsOnly = true;
		else if (!operandsOnly && arg.dynamic) {
			return deny(`\`rm ${arg.text}\`: the guard cannot read an option`);
		} else if (!operandsOnly && arg.text.startsWith("-")) {
			if (arg.text === "--recursive" || hasShortFlag(arg.text, "r") || hasShortFlag(arg.text, "R")) recursive = true;
		} else operands.push(arg);
	}
	if (!recursive) return ALLOW;
	for (const operand of operands) {
		if (operand.dynamic) return deny(`\`rm -r ${operand.text}\`: the guard cannot resolve the path`);
		if (unknownTilde(operand)) return deny(`\`rm -r ${operand.text}\`: the guard cannot resolve the home folder`);
		const text = expandHome(operand.text);
		if (text.split(/[/\\]/).includes("..")) return deny(`\`rm -r ${operand.text}\`: a path with \`..\``);
		if (!isAbsolute(text) && state.cwd === undefined) {
			return deny(`\`rm -r ${operand.text}\`: the guard lost track of the current folder (\`cd\`)`);
		}
		if (operand.glob && /[*?[]/.test(text)) {
			// Check the folder above the first glob segment. A bare wildcard there
			// (`*`, `.*`) removes everything in that folder.
			const segments = text.split("/");
			const at = segments.findIndex((seg) => /[*?[]/.test(seg));
			const bare = /^\.?\*+$/.test(segments[at]);
			const parent = segments.slice(0, at).join("/") || (text.startsWith("/") ? "/" : ".");
			const dir = resolveReal(state.cwd ?? "/", parent);
			if (!isInside(state.root, dir)) return deny(`\`rm -r ${operand.text}\`: outside the project root`);
			if (bare && dir === state.root) return deny(`\`rm -r ${operand.text}\`: everything in the project root`);
			continue;
		}
		const path = resolveReal(state.cwd ?? "/", text);
		if (path === "/" || path === homedir()) return deny(`\`rm -r ${operand.text}\`: \`${path}\``);
		if (path === state.root) return deny(`\`rm -r ${operand.text}\`: the project root`);
		if (!isInside(state.root, path)) return deny(`\`rm -r ${operand.text}\`: outside the project root`);
	}
	return ALLOW;
}

/** Check a path that a command writes: a redirect target or a `tee` file. */
function checkWriteTarget(target: Word, state: ShellState, what: string): GuardVerdict {
	if (target.dynamic) return deny(`${what} \`${target.text}\`: the guard cannot resolve the path`);
	if (unknownTilde(target)) return deny(`${what} \`${target.text}\`: the guard cannot resolve the home folder`);
	const text = expandHome(target.text);
	if (isSafeWriteTarget(text)) return ALLOW;
	if (!isAbsolute(text) && state.cwd === undefined) {
		return deny(`${what} \`${target.text}\`: the guard lost track of the current folder (\`cd\`)`);
	}
	const path = resolveReal(state.cwd ?? "/", text);
	if (!isInside(state.root, path)) return deny(`${what} \`${target.text}\`: outside the project root`);
	if (isInsideGitDir(state.root, path)) return deny(`${what} \`${target.text}\`: ${GIT_DIR_REASON}`);
	return ALLOW;
}

const GIT_DIR_REASON = "a file in `.git/` (its config can define an alias, its hooks run on commit)";

/** True when `path` is in the root's `.git` folder. */
function isInsideGitDir(root: string, path: string): boolean {
	return isInside(join(root, ".git"), path);
}

const XARGS_OPTIONS_WITH_VALUE = new Set(["-n", "-I", "-P", "-L", "-d", "-E", "-s", "-a", "--max-args", "--arg-file"]);

function checkXargs(args: Word[]): GuardVerdict {
	let i = 0;
	while (i < args.length && args[i].text.startsWith("-")) i += XARGS_OPTIONS_WITH_VALUE.has(args[i].text) ? 2 : 1;
	const target = unwrap(args.slice(i))[0];
	if (!target) return ALLOW;
	const name = basename(target.text);
	if (target.dynamic) return deny("`xargs` with a command the guard cannot read");
	if (name === "rm" || name === "git" || SHELLS.has(name) || PRIVILEGE.has(name) || name === "eval") {
		return deny(`\`xargs ${name}\` runs \`${name}\` on input the guard cannot see`);
	}
	return ALLOW;
}

/** The script of `sh -c '…'`, or undefined when the shell reads a file or stdin. */
function shellScript(args: Word[]): Word | undefined | "none" {
	for (let i = 0; i < args.length; i++) {
		const arg = args[i].text;
		if (arg === "--") return "none";
		if (/^-[A-Za-z]*c[A-Za-z]*$/.test(arg)) return args[i + 1];
		if (!arg.startsWith("-") && !arg.startsWith("+")) return "none";
	}
	return "none";
}

function checkSimpleCommand(cmd: SimpleCommand, state: ShellState): GuardVerdict {
	for (const r of cmd.redirects) {
		// `2>&1`, `>&-`: a copy of a file descriptor writes no file.
		const fdCopy = (r.op === ">&" || r.op === "<&") && !r.target.dynamic && /^(\d+|-)$/.test(r.target.text);
		if (r.op.includes(">") && !fdCopy) {
			const verdict = checkWriteTarget(r.target, state, "a redirect to");
			if (!verdict.ok) return verdict;
		}
	}
	// `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.p …`, `env GIT_CONFIG_PARAMETERS=…`,
	// `export GIT_CONFIG_…`: git reads config from these variables, alias included.
	const gitEnv = cmd.words.find((w) => /^GIT_CONFIG\w*(=|$)/.test(w.text));
	if (gitEnv) return deny(`\`${gitEnv.text.split("=")[0]}\` sets git config, which can define an alias`);
	const words = unwrap(cmd.words);
	if (words.length === 0) return ALLOW;
	const head = words[0];
	if (head.dynamic) return deny(`a command name the guard cannot read (\`${head.text}\`)`);
	const name = basename(head.text);
	const args = words.slice(1);

	if (PRIVILEGE.has(name)) return deny(`\`${name}\` runs commands as another user`);
	if (name === "function" || name === "coproc") return deny(`a ${name} definition the guard cannot check`);
	if (name === "cd" || name === "pushd") {
		const target = args.find((a) => !a.text.startsWith("-"));
		if (!target) state.cwd = name === "cd" ? homedir() : undefined;
		else if (target.dynamic || target.text === "-" || unknownTilde(target)) state.cwd = undefined;
		else if (state.cwd !== undefined || isAbsolute(expandHome(target.text))) {
			state.cwd = resolveReal(state.cwd ?? "/", expandHome(target.text));
		}
		return ALLOW;
	}
	if (name === "popd") {
		state.cwd = undefined;
		return ALLOW;
	}
	if (name === "git") return checkGit(args);
	if (name === "rm") return checkRecursiveRm(args, state);
	if (name === "find") return checkFindExec(args, state);
	if (name === "xargs") return checkXargs(args);
	if (name === "tee") {
		for (const arg of args) {
			if (arg.text.startsWith("-") && !arg.dynamic) continue;
			const verdict = checkWriteTarget(arg, state, "`tee` to");
			if (!verdict.ok) return verdict;
		}
		return ALLOW;
	}
	if (name === "eval") {
		if (cmd.pipedInto) return deny("a pipe into `eval`");
		if (args.some((a) => a.dynamic)) return deny("`eval` of text the guard cannot read");
		return checkScript(args.map((a) => a.text).join(" "), state);
	}
	if (name === "source" || name === ".") {
		if (cmd.pipedInto && args.length === 0) return deny("a pipe into `source`");
		if (args.some((a) => a.procSub)) return deny("`source` of a process substitution");
		if (args[0]?.text === "/dev/stdin" || args[0]?.text === "-") return deny("`source` of stdin");
		return ALLOW;
	}
	if (SHELLS.has(name)) {
		if (args.some((a) => a.procSub)) return deny(`\`${name}\` with a process substitution`);
		const script = shellScript(args);
		if (script === undefined) return deny(`\`${name} -c\` with no script`);
		if (script !== "none") {
			if (script.dynamic) return deny(`\`${name} -c\` with a script the guard cannot read`);
			return checkScript(script.text, { ...state, depth: state.depth + 1 });
		}
		const file = args.find((a) => !a.text.startsWith("-") && !a.text.startsWith("+"));
		const readsStdin =
			!file || file.text === "/dev/stdin" || args.some((a) => !a.dynamic && hasShortFlag(a.text, "s"));
		if (!readsStdin) return ALLOW;
		if (cmd.pipedInto) return deny(`a pipe into \`${name}\` runs text the guard cannot see`);
		return checkStdinScript(cmd, name, state);
	}
	return ALLOW;
}

/** `find … -exec/-execdir/-ok/-okdir CMD … ;` / `+`: check the command it runs. */
const FIND_EXEC = new Set(["-exec", "-execdir", "-ok", "-okdir"]);

function checkFindExec(args: Word[], state: ShellState): GuardVerdict {
	if (state.depth > MAX_DEPTH) return deny("commands nested too deep");
	for (let i = 0; i < args.length; i++) {
		if (!FIND_EXEC.has(args[i].text)) continue;
		const words: Word[] = [];
		let j = i + 1;
		while (j < args.length && args[j].text !== ";" && args[j].text !== "+") {
			words.push(args[j]);
			j++;
		}
		if (words.length > 0) {
			const verdict = checkSimpleCommand(
				{ words, redirects: [], pipedInto: false, heredocs: [] },
				{ ...state, depth: state.depth + 1 },
			);
			if (!verdict.ok) return verdict;
		}
		i = j;
	}
	return ALLOW;
}

/** A shell that reads its script from stdin: check the heredoc, here-string or file that feeds it. */
function checkStdinScript(cmd: SimpleCommand, name: string, state: ShellState): GuardVerdict {
	const nestedState = { ...state, depth: state.depth + 1 };
	for (const r of cmd.redirects) {
		if (r.op === "<" && r.target.procSub) return deny(`\`${name}\` that reads a process substitution`);
		if (r.op === "<<<") {
			if (r.target.dynamic) return deny(`\`${name} <<<\` with a script the guard cannot read`);
			const verdict = checkScript(r.target.text, nestedState);
			if (!verdict.ok) return verdict;
		}
	}
	for (const body of cmd.heredocs) {
		const verdict = checkScript(body, nestedState);
		if (!verdict.ok) return verdict;
	}
	return ALLOW;
}

function checkScript(script: string, state: ShellState): GuardVerdict {
	if (state.depth > MAX_DEPTH) return deny("commands nested too deep");
	let parsed: Parsed;
	try {
		parsed = parse(script);
	} catch (e) {
		const why = e instanceof ParseError ? e.message : "a syntax error";
		return deny(`the guard cannot parse the command (${why})`);
	}
	for (const body of parsed.nested) {
		// A nested script runs in a subshell: its `cd` does not move the outer shell.
		const verdict = checkScript(body, { ...state, depth: state.depth + 1 });
		if (!verdict.ok) return verdict;
	}
	for (const cmd of parsed.commands) {
		const verdict = checkSimpleCommand(cmd, state);
		if (!verdict.ok) return verdict;
	}
	return ALLOW;
}

/**
 * Decide whether a worker may run a `bash` command. `root` is the project root,
 * `cwd` the folder the command starts in; both realpath.
 */
export function checkWorkerCommand(command: string, root: string, cwd: string): GuardVerdict {
	if (command.trim() === "") return ALLOW;
	return checkScript(command, { root, cwd, depth: 0 });
}

/** Decide whether a worker may `edit` or `write` a path. */
export function checkWorkerPath(path: string, root: string, cwd: string): GuardVerdict {
	if (typeof path !== "string" || path.trim() === "") return deny("an empty path");
	const cleaned = path.replace(/^@/, "");
	if (cleaned.startsWith("~") && cleaned !== "~" && !cleaned.startsWith("~/")) {
		return deny(`\`${path}\`: the guard cannot resolve the home folder`);
	}
	const resolved = resolveReal(cwd, expandHome(cleaned));
	if (!isInside(root, resolved)) return deny(`\`${path}\` is outside the project root \`${root}\``);
	if (isInsideGitDir(root, resolved)) return deny(`\`${path}\` is ${GIT_DIR_REASON}`);
	return ALLOW;
}

const HOW_TO_TURN_OFF =
	'If the user wants this, they run it. To turn the guard off, set "workerGuard": false in ~/.config/mono-pi/models.json.';

/** The inline extension that guards a worker child session. */
export function workerGuard(cwd: string): InlineExtension {
	const start = resolveReal(cwd, ".");
	const root = findProjectRoot(start);
	return {
		name: WORKER_GUARD_EXTENSION_NAME,
		hidden: true,
		factory: (pi: ExtensionAPI) => {
			pi.on("tool_call", async (event) => {
				let verdict: GuardVerdict = ALLOW;
				if (isToolCallEventType("bash", event)) verdict = checkWorkerCommand(event.input.command, root, start);
				else if (isToolCallEventType("edit", event) || isToolCallEventType("write", event)) {
					verdict = checkWorkerPath(event.input.path, root, start);
				}
				if (verdict.ok) return undefined;
				return { block: true, reason: `The worker guard blocked this call: ${verdict.reason}. ${HOW_TO_TURN_OFF}` };
			});
		},
	};
}
