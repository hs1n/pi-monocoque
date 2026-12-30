/**
 * guard rules — the command and path checks shared by the guards that protect
 * a session from operations that cannot be undone or that reach outside the
 * project.
 *
 * It is a DENY list: a command that matches no rule runs. Two consumers load
 * these rules: the `worker` child guard in `mono-subagent` and the
 * main-session guard in `mono-bash-guard`. The rules:
 *
 * - git: `push` (with the `allowBranchPush` option, only a push that names
 *   both a remote and a branch, with no force or delete, run in the project's
 *   own repository, and whose every destination is a branch outside the
 *   protected patterns and other than the remote's default branch);
 *   `remote add` / `set-url` / `rename` / `set-head`, `symbolic-ref` or
 *   `update-ref` of a `refs/remotes/` ref, and a config write of a push target
 *   (`remote.<name>.url` / `pushurl` / `push`, `url.<base>.*`); `reset --hard`; `clean -f` / `--force`; `checkout` or
 *   `restore` of the whole tree (`.`, `:/`, `*`) or of a glob pathspec, and
 *   `checkout -f`; any `-c` or `--config-env` global option whose key can run
 *   a program, and a `git config` write of such a key or outside the project
 *   (including `--global` / `--system`, and with `-C` / `--git-dir` /
 *   `--work-tree`). Global options (`-C dir`, `--git-dir`…) are skipped
 *   first, so `git -C x push` is still a push; an unknown global option is
 *   blocked.
 * - `sudo`, `sudoedit`, `doas`, `su`, `pkexec`, `run0`.
 * - Any `rm` of a path outside the project root, `/`, `~`, the project root,
 *   or `.git/`, and a recursive `rm` of a path with a `..` segment, a bare
 *   wildcard in the root, or a path the guard cannot resolve (`$VAR`, `$(…)`).
 *   A long option the guard cannot read (an abbreviation) is blocked.
 * - A pipe into a shell (`curl … | sh`), a compound command (`(` / `{` / `if`
 *   …), `eval` or `source`; a shell or `source` with a process substitution
 *   (`bash <(curl …)`); a shell or source path that names stdin (`-`,
 *   `/dev/stdin`, `/dev/fd/<n>`, `/proc/self/fd/<n>`); `eval` or `sh -c`
 *   whose script is not a plain string.
 * - An output redirect, or a `tee` file, outside the project. `/dev/null`,
 *   `/dev/stdout`, `/dev/stderr`, `/dev/tty`, `/dev/fd/<n>` and the system temp
 *   folder are allowed.
 * - `xargs` that runs `rm`, `git`, a shell or a privilege command (their
 *   arguments come from input the guard cannot see) or whose command the
 *   rules block, and a `find` whose start path is outside the project or that uses `-delete` /
 *   `-fprint…` / `-fls`, and a `find -exec` / `-execdir` / `-ok` / `-okdir`
 *   action whose command the rules block.
 * - `edit` or `write` of a path outside the project root.
 *
 * Commands inside `$(…)`, backticks, `<(…)`, `( … )` groups, `sh -c '…'` and
 * `eval '…'` are checked by the same rules. `cd` is followed, so a relative
 * path resolves from the folder the shell is in at that point. A `cd` after
 * `&&` or `||` may not run, so after its and-or list the folder is unknown. A command that
 * the guard cannot parse is blocked: the default for doubt is deny. A wrapper
 * (`env`, `nice`, `stdbuf`, `timeout`, `command`, `exec`, `time`, `setsid`,
 * `busybox`) is looked through, and an option of a wrapper the guard cannot
 * read is blocked. An environment assignment that changes how the shell or
 * git runs a program (`BASH_ENV`, `PATH`, `GIT_SSH_COMMAND`…) is blocked.
 * `{a,b}` brace expansion marks a word dynamic, so `{rm,-rf} /` is blocked.
 *
 * The project root is the nearest folder at or above the session's `cwd` that
 * has `.git`, else `cwd`. A `cwd` without `.git` that is the home folder or a
 * folder above it (`/` too) is no project: every path rule that allows a path
 * inside the root denies it, so `rm -r ~/Documents` from a session started in
 * HOME is blocked. Paths resolve through symlinks component by component, so a
 * symlink cannot lead out of the root.
 */

import { existsSync, lstatSync, readFileSync, readlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export type GuardVerdict = { ok: true } | { ok: false; reason: string };

const deny = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });
const ALLOW: GuardVerdict = { ok: true };

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

/**
 * Resolve `p` against `base` one component at a time, following each symlink the
 * way the kernel does. `..` applies to the folder reached so far, so
 * `link/../x` through a symlinked `link` lands beside the link target, not in
 * the project; lexical `resolve()` would hide that escape. A broken symlink is
 * followed by its link target, and a missing component keeps the lexical rest.
 */
function resolveReal(base: string, p: string, depth = 0): string {
	if (depth > 40) return resolve(base, p);
	const anchor = isAbsolute(base) ? base : resolve(base);
	const start = isAbsolute(p) ? p : `${anchor.replace(/\/+$/, "")}/${p}`;
	const parts = start.split("/").filter((seg) => seg !== "" && seg !== ".");
	let current = "/";
	for (let i = 0; i < parts.length; i++) {
		const part = parts[i];
		if (part === "..") {
			current = dirname(current);
			continue;
		}
		const next = current === "/" ? `/${part}` : `${current}/${part}`;
		let link: string | undefined;
		try {
			if (lstatSync(next).isSymbolicLink()) link = readlinkSync(next);
		} catch {
			// The component does not exist yet: the rest is lexical.
			return join(next, ...parts.slice(i + 1));
		}
		if (link === undefined) {
			current = next;
			continue;
		}
		const rest = parts.slice(i + 1).join("/");
		const target = resolveReal(dirname(next), link, depth + 1);
		return rest ? resolveReal(target, rest, depth + 1) : target;
	}
	return current;
}

/** True when `p` is `root` or inside it. Both must be absolute and resolved. */
function isInside(root: string, p: string): boolean {
	const rel = relative(root, p);
	return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** The nearest folder at or above `cwd` that has `.git`, else `cwd`. Realpath. */
function findProjectRoot(cwd: string): string {
	const start = resolveReal(cwd, ".");
	let dir = start;
	for (;;) {
		if (existsSync(join(dir, ".git"))) return dir;
		const parent = dirname(dir);
		if (parent === dir) return start;
		dir = parent;
	}
}

/**
 * True when `root` is no project: it has no `.git` (so it is the session's
 * `cwd`), and it is the home folder or a folder above it, such as `/`. Inside
 * such a root, every file of the user is "inside the project".
 */
function isNoProject(root: string): boolean {
	return !existsSync(join(root, ".git")) && isInside(root, resolveReal("/", homedir()));
}

/** `~` and `~/x` → the home folder. Other words are returned unchanged. */
function expandHome(p: string): string {
	if (p === "~") return homedir();
	if (p.startsWith("~/")) return join(homedir(), p.slice(2));
	return p;
}

/** True when a word is a tilde expansion of another user (`~name`), which the guard cannot resolve. */
function unknownTilde(word: Word): boolean {
	return word.tildeUnquoted && word.text.startsWith("~") && word.text !== "~" && !word.text.startsWith("~/");
}

/** `~` and `~/x` expand to the home folder only when the leading tilde was unquoted. */
function expandHomeWord(word: Word): string {
	return word.tildeUnquoted ? expandHome(word.text) : word.text;
}

/** Folders a redirect may write to although they are outside the project. */
const SAFE_WRITE_PATHS = ["/dev/null", "/dev/stdout", "/dev/stderr", "/dev/tty"];

/**
 * The scratch folders: the system temp folder and `/tmp`. On macOS `tmpdir()` is
 * `/var/folders/…/T`, not `/tmp`, but models write to `/tmp` by habit.
 */
function tempRoots(): string[] {
	const roots = [tmpdir(), "/tmp", "/private/tmp"].map((r) => resolveReal("/", r));
	return [...new Set(roots)];
}

function isSafeWriteTarget(p: string): boolean {
	if (!isAbsolute(p)) return false;
	if (SAFE_WRITE_PATHS.includes(p) || /^\/dev\/fd\/\d+$/.test(p)) return true;
	const real = resolveReal("/", p);
	return tempRoots().some((tmp) => isInside(tmp, real));
}

/**
 * True when `rm` may remove `word`: an absolute path strictly inside a scratch
 * folder, after symlinks, with no `..`. A glob must not sit right under the
 * scratch folder (`rm -rf /tmp/*` removes other programs' files). The home
 * folder and the project root are never scratch, even when they live in one.
 */
function isTempRmTarget(word: Word, root: string): boolean {
	if (word.dynamic || unknownTilde(word)) return false;
	const text = expandHomeWord(word);
	if (!isAbsolute(text) || text.split("/").includes("..")) return false;
	const real = resolveReal("/", text);
	// A home folder or a project that lives in a scratch folder keeps its own rules.
	const home = resolveReal("/", homedir());
	if (isInside(home, real) || isInside(real, home)) return false;
	if (isInside(root, real) || isInside(real, root)) return false;
	return tempRoots().some((tmp) => {
		if (real === tmp || !isInside(tmp, real)) return false;
		if (!word.glob) return true;
		const first = relative(tmp, real).split(sep)[0] ?? "";
		return !/[*?[]/.test(first);
	});
}

type PathPolicyResult = { ok: true; path: string; glob: boolean; segment: string } | { ok: false; reason: string };

interface PathPolicyOptions {
	root: string;
	cwd: string | undefined;
	/** Reason prefix for the subject, e.g. `` `rm /` `` or `` a redirect to `x` ``. */
	subject: string;
	word: Word;
	/** Allow the safe write paths (`/dev/...`, the system temp folder). */
	safeWrite?: boolean;
	/** Treat a glob word as its parent folder (`rm` and `find`). */
	globParent?: boolean;
	/** Check after home expansion and before the lost-track check (`rm` `..`). */
	beforeResolve?: (text: string) => string | undefined;
	/** Check on the resolved path before the common root and `.git/` checks. */
	beforeCommon?: (path: string) => string | undefined;
	/** Check on a glob word's resolved parent folder. */
	afterGlob?: (dir: string, segment: string) => string | undefined;
}

/** One path policy for `rm`, write targets, `find` roots and `checkPath`. */
function checkPathPolicy(opts: PathPolicyOptions): PathPolicyResult {
	const { root, cwd, subject, word } = opts;
	if (word.dynamic) return deny(`${subject}: the guard cannot resolve the path`);
	if (unknownTilde(word)) return deny(`${subject}: the guard cannot resolve the home folder`);
	const text = expandHomeWord(word);
	if (opts.safeWrite && isSafeWriteTarget(text)) return { ok: true, path: text, glob: false, segment: "" };
	if (isNoProject(root)) {
		return deny(
			`${subject}: no project here (the session started in \`${root}\` without \`.git\`) — start Pi in a project folder`,
		);
	}
	const beforeResolve = opts.beforeResolve?.(text);
	if (beforeResolve) return deny(beforeResolve);
	if (!isAbsolute(text) && cwd === undefined) {
		return deny(`${subject}: the guard lost track of the current folder (\`cd\`)`);
	}
	if (opts.globParent && word.glob && /[*?[]/.test(text)) {
		const segments = text.split("/");
		// A glob folder segment that can match `..` (`.?`, `.[.]`, `.*` in bash 3.2) climbs out.
		if (segments.slice(0, -1).some((seg) => /[*?[]/.test(seg) && globMatches(seg, ".."))) {
			return deny(`${subject}: a glob that can match \`..\``);
		}
		const at = segments.findIndex((seg) => /[*?[]/.test(seg));
		const segment = segments[at];
		const parent = segments.slice(0, at).join("/") || (text.startsWith("/") ? "/" : ".");
		const dir = resolveReal(cwd ?? "/", parent);
		if (!isInside(root, dir)) return deny(`${subject}: outside the project root`);
		if (isInsideGitDir(root, dir)) return deny(`${subject}: ${GIT_DIR_REASON}`);
		const afterGlob = opts.afterGlob?.(dir, segment);
		if (afterGlob) return deny(afterGlob);
		return { ok: true, path: dir, glob: true, segment };
	}
	const path = resolveReal(cwd ?? "/", text);
	const beforeCommon = opts.beforeCommon?.(path);
	if (beforeCommon) return deny(beforeCommon);
	if (!isInside(root, path)) return deny(`${subject}: outside the project root`);
	if (isInsideGitDir(root, path)) return deny(`${subject}: ${GIT_DIR_REASON}`);
	return { ok: true, path, glob: false, segment: "" };
}

// ---------------------------------------------------------------------------
// Tokenizer
// ---------------------------------------------------------------------------

/** One shell word. `dynamic`: the shell expands it at run time (`$VAR`, `$(…)`). */
export interface Word {
	text: string;
	dynamic: boolean;
	/** True when any part of the word was quoted or escaped. */
	quoted: boolean;
	/** True when the word holds a process substitution `<(…)` / `>(…)`. */
	procSub: boolean;
	/** True when the word holds an unquoted `*`, `?` or `[`. */
	glob: boolean;
	/** True when the first character is an unquoted `~` (a shell tilde expansion). */
	tildeUnquoted: boolean;
}

export interface Redirect {
	/** `>`, `>>`, `>|`, `&>`, `&>>`, `<`, `<<<`, `>&`, `<&`. */
	op: string;
	target: Word;
}

export interface SimpleCommand {
	words: Word[];
	redirects: Redirect[];
	/** True when a `|` feeds this command's stdin. */
	pipedInto: boolean;
	/** True when the command runs in a subshell: a pipe member or a background job. */
	subshell: boolean;
	/** The bodies of the heredocs that feed this command's stdin. */
	heredocs: string[];
	/**
	 * The `&&` or `||` before this pipeline in an and-or list; absent for the
	 * first pipeline of a list. A pipe member has the operator of its pipeline.
	 */
	op?: "&&" | "||";
	/** True when a `&` ends this command: its and-or list runs in the background. */
	background?: boolean;
	/**
	 * The reserved words in command position, in order: `if`, `then`, `elif`,
	 * `else`, `fi`, `while`, `until`, `for`, `select`, `do`, `done`, `case`,
	 * `esac`, `{`, `}` and `!`. Only words that are not quoted count.
	 */
	keywords?: string[];
}

export interface Parsed {
	commands: SimpleCommand[];
	/** Scripts the shell runs on its own: `$(…)`, backticks, `<(…)`, `( … )`, heredoc substitutions. */
	nested: string[];
}

export class ParseError extends Error {}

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

/**
 * True when a `$(…)` body is arithmetic `$((…))`. Bash reads `$((` as
 * arithmetic only when the inner `(` closes just before the outer `)`. Else it
 * reads `$(` and a subshell: `$((true); (rm x))` runs `rm`.
 */
function isArithmetic(body: string): boolean {
	if (!body.startsWith("(")) return false;
	try {
		return findClosingParen(body, 1) === body.length - 1;
	} catch {
		return false;
	}
}

/** The scripts that a `$(…)` body runs: the body itself, or the substitutions in an arithmetic body. */
function parenSubstitutionBodies(body: string): string[] {
	return isArithmetic(body) ? substitutionsIn(body) : [body];
}

/** What a `${…}` scan found: the index after its `}`, the scripts in it, and a process substitution. */
interface BraceScan {
	end: number;
	bodies: string[];
	procSub: boolean;
}

/**
 * Scan a `${…}` word from `start` (just after `${`) to its closing `}`, as bash
 * does. Bash ends it at the first `}` that is not quoted, so `${a-'}'}` ends at
 * the last `}`. Backslashes, double quotes, nested `${…}`, `$(…)` and
 * backticks are followed. `singleQuotes` tells whether `'…'` and `$'…'` quote;
 * `procSubs` tells whether `<(…)` and `>(…)` run (not in double quotes).
 */
function scanBraceParam(s: string, start: number, singleQuotes: boolean, procSubs: boolean): BraceScan {
	const bodies: string[] = [];
	let procSub = false;
	let j = start;
	while (j < s.length) {
		const d = s[j];
		const next = s[j + 1];
		if (d === "}") return { end: j + 1, bodies, procSub };
		if (d === "\\") j += 2;
		else if (d === "'" && singleQuotes) {
			const end = s.indexOf("'", j + 1);
			if (end < 0) throw new ParseError("an unclosed quote");
			j = end + 1;
		} else if (d === "$" && next === "'" && singleQuotes) {
			j += 2;
			while (j < s.length && s[j] !== "'") j += s[j] === "\\" ? 2 : 1;
			if (j >= s.length) throw new ParseError("an unclosed quote");
			j++;
		} else if (d === '"') {
			j = skipDoubleQuoted(s, j + 1, bodies);
		} else if (d === "`") {
			const end = findClosingBacktick(s, j + 1);
			bodies.push(s.slice(j + 1, end));
			j = end + 1;
		} else if (d === "$" && next === "(") {
			const end = findClosingParen(s, j + 2);
			bodies.push(...parenSubstitutionBodies(s.slice(j + 2, end)));
			j = end + 1;
		} else if (d === "$" && next === "{") {
			const inner = scanBraceParam(s, j + 2, singleQuotes, procSubs);
			bodies.push(...inner.bodies);
			procSub ||= inner.procSub;
			j = inner.end;
		} else if ((d === "<" || d === ">") && next === "(" && procSubs) {
			const end = findClosingParen(s, j + 2);
			bodies.push(s.slice(j + 2, end));
			procSub = true;
			j = end + 1;
		} else j++;
	}
	throw new ParseError("an unclosed `${`");
}

/**
 * Scan a `${…}` word. Inside double quotes, bash versions differ on whether
 * `'…'` hides a `}`. The guard scans both ways and denies when the ends differ.
 */
function scanBraceParamChecked(s: string, start: number, inDoubleQuotes: boolean): BraceScan {
	if (!inDoubleQuotes) return scanBraceParam(s, start, true, true);
	const quoting = scanBraceParam(s, start, true, false);
	const literal = scanBraceParam(s, start, false, false);
	if (quoting.end !== literal.end) throw new ParseError("a `'` inside a double-quoted parameter expansion");
	return { end: quoting.end, bodies: [...quoting.bodies, ...literal.bodies], procSub: false };
}

/** Skip a double-quoted string from `start` (just after `"`); collect its substitutions. Returns the index after `"`. */
function skipDoubleQuoted(s: string, start: number, bodies: string[]): number {
	let j = start;
	while (j < s.length) {
		const d = s[j];
		const next = s[j + 1];
		if (d === '"') return j + 1;
		if (d === "\\") j += 2;
		else if (d === "`") {
			const end = findClosingBacktick(s, j + 1);
			bodies.push(s.slice(j + 1, end));
			j = end + 1;
		} else if (d === "$" && next === "(") {
			const end = findClosingParen(s, j + 2);
			bodies.push(...parenSubstitutionBodies(s.slice(j + 2, end)));
			j = end + 1;
		} else if (d === "$" && next === "{") {
			const inner = scanBraceParamChecked(s, j + 2, true);
			bodies.push(...inner.bodies);
			j = inner.end;
		} else j++;
	}
	throw new ParseError("an unclosed quote");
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
/**
 * Bash splits words only at a space or a tab. A CR, VT, FF or NBSP byte is part
 * of a word, so `echo a<CR>#; rm -rf ~` runs `rm`: the `#` is not a comment.
 */
const SPACE = new Set([" ", "\t"]);
const COMPOUND_START = new Set(["{", "if", "then", "else", "elif", "for", "while", "until", "case", "select", "do"]);
/** The reserved words that `parse` records in `SimpleCommand.keywords`. */
const RESERVED = new Set([...COMPOUND_START, "fi", "done", "esac", "}", "!"]);
/** After these words, the rest of the command is a header, not a command. */
const HEADER_START = new Set(["for", "select", "case"]);

/** Split a command line into simple commands. Throws ParseError on shell syntax it does not follow. */
/**
 * Remove every backslash-newline outside single quotes, as bash does before it
 * splits words: `git pu\<newline>sh` runs `git push`, and inside double quotes
 * too. Done before parsing, so a continuation can neither split a word the
 * guard checks nor leave an empty word in its place.
 *
 * A heredoc body is copied line by line: quotes in it open nothing, a quoted
 * heredoc (`<<'EOF'`) keeps its backslash-newlines as bash does, and an
 * unquoted one joins them, as bash does too.
 */
export function joinLineContinuations(command: string): string {
	let out = "";
	let single = false;
	let double = false;
	const pending: Array<{ delimiter: string; quoted: boolean; stripTabs: boolean }> = [];
	for (let i = 0; i < command.length; i++) {
		const c = command[i];
		if (!single && !double && c === "<" && command[i + 1] === "<" && command[i + 2] !== "<") {
			const opener = command.slice(i).match(/^<<(-?)[ \t]*((?:[^\s;&|()<>'"\\]|'[^']*'|"[^"]*"|\\.)+)/);
			if (opener) {
				const word = opener[2];
				pending.push({
					delimiter: word.replace(/'([^']*)'|"([^"]*)"|\\(.)/g, "$1$2$3"),
					quoted: /['"\\]/.test(word),
					stripTabs: opener[1] === "-",
				});
				out += opener[0];
				i += opener[0].length - 1;
				continue;
			}
		}
		if (c === "\n" && !single && !double && pending.length > 0) {
			out += c;
			i = copyHeredocBodies(command, i + 1, pending.splice(0), (text) => {
				out += text;
			});
			continue;
		}
		if (single) {
			if (c === "'") single = false;
			out += c;
		} else if (c === "\\") {
			const next = command[i + 1];
			if (next === "\n") {
				i++;
			} else {
				out += c + (next ?? "");
				i++;
			}
		} else if (c === "#" && !double && (i === 0 || /[ \t\n;&|()<>]/.test(command[i - 1]))) {
			// A comment runs to the end of the line; a quote in it opens nothing.
			const nl = command.indexOf("\n", i);
			const end = nl < 0 ? command.length : nl;
			out += command.slice(i, end);
			i = end - 1;
		} else {
			if (c === '"') double = !double;
			else if (c === "'" && !double) single = true;
			out += c;
		}
	}
	return out;
}

/**
 * Copy the bodies of the heredocs opened on one line, starting at `from`, and
 * return the index of the last character copied. A body ends at its delimiter
 * line, or at the end of the command (the parser reports that one).
 */
function copyHeredocBodies(
	command: string,
	from: number,
	heredocs: Array<{ delimiter: string; quoted: boolean; stripTabs: boolean }>,
	emit: (text: string) => void,
): number {
	let i = from;
	for (const heredoc of heredocs) {
		while (i < command.length) {
			// One logical line: an unquoted body joins its backslash-newlines.
			let line = "";
			let end = i;
			while (end < command.length && command[end] !== "\n") {
				if (!heredoc.quoted && command[end] === "\\" && command[end + 1] === "\n") {
					end += 2;
					continue;
				}
				line += command[end];
				end++;
			}
			emit(command[end] === "\n" ? `${line}\n` : line);
			i = end + 1;
			const compared = heredoc.stripTabs ? line.replace(/^\t+/, "") : line;
			if (compared === heredoc.delimiter) break;
		}
	}
	return i - 1;
}

export function parse(command: string): Parsed {
	const commands: SimpleCommand[] = [];
	const nested: string[] = [];
	const heredocs: Array<{ delimiter: string; quoted: boolean; stripTabs: boolean; owner: SimpleCommand }> = [];
	const newCommand = (pipedInto: boolean, op: "&&" | "||" | undefined): SimpleCommand => ({
		words: [],
		redirects: [],
		pipedInto,
		subshell: pipedInto,
		heredocs: [],
		...(op ? { op } : {}),
	});
	let current = newCommand(false, undefined);
	/** True when a `( … )` group stands in the place of the current command. */
	let group = false;
	let i = 0;
	const s = joinLineContinuations(command);

	/** End the current command. `listOp` is the `&&` or `||` after it; absent at `;`, `&`, a newline or `|`. */
	const endCommand = (pipedNext: boolean, listOp?: "&&" | "||") => {
		if (pipedNext) current.subshell = true;
		const empty = current.words.length === 0 && current.redirects.length === 0;
		if (!empty) commands.push(current);
		else if (pipedNext || current.pipedInto) throw new ParseError("an empty command in a pipeline");
		// A `( … )` group keeps its place in the list, so its `&&`, `||` or `&` is not lost.
		else if (group) commands.push(current);
		// A pipe member keeps its pipeline's operator. A newline after `&&` or `||` keeps it too.
		const op = pipedNext ? current.op : (listOp ?? (empty && !group ? current.op : undefined));
		group = false;
		current = newCommand(pipedNext, op);
	};

	/** Read one word from `i`. Returns undefined at an operator, a space or the end. */
	const readWord = (): Word | undefined => {
		const word: Word = {
			text: "",
			dynamic: false,
			quoted: false,
			procSub: false,
			glob: false,
			tildeUnquoted: false,
		};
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
				if (word.text === "" && c === "~" && !word.quoted) word.tildeUnquoted = true;
				if (c === "{") {
					// `{a,b}` and `{1..3}` brace expansion can build a command, an
					// option or a path that the guard would not see. Mark it dynamic.
					// Look at the rest of the word, not only up to the first `}`: bash
					// skips a `}` seen before any comma, so `""{},/x}` expands to `} /x`.
					const rest = s.slice(i + 1);
					// An escaped blank (`\ `) does not end the word.
					const end = rest.search(/(?<!\\)[\s;|&<>()]/);
					const span = end < 0 ? rest : rest.slice(0, end);
					if (span.includes("}") && (span.includes(",") || span.includes(".."))) word.dynamic = true;
				}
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
			// `$((…))` is arithmetic: check its inner text for substitutions only.
			nested.push(...parenSubstitutionBodies(s.slice(i + 2, end)));
			word.dynamic = true;
			word.text += "$CMD";
			return end + 1;
		}
		if (next === "{") {
			const scan = scanBraceParamChecked(s, i + 2, inDoubleQuotes);
			nested.push(...scan.bodies);
			if (scan.procSub) word.procSub = true;
			word.dynamic = true;
			word.text += "$VAR";
			return scan.end;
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
			if (d === "'") {
				// Bash cuts the string at a NUL (`$'push\0'` is `push`), so the decoded text is not what runs.
				if (word.text.includes("\0")) throw new ParseError("a NUL in `$'…'`");
				return j + 1;
			}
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

		// A `#` that starts a word starts a comment, after other words too
		// (`echo #<<EOF` is `echo`, not a heredoc), and runs to the end of the line.
		if (c === "#") {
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
				endCommand(false, "||");
			} else {
				i += next === "&" ? 2 : 1;
				endCommand(true);
			}
			continue;
		}
		if (c === "&" && next === "&") {
			i += 2;
			endCommand(false, "&&");
			continue;
		}
		if (c === "(") {
			if (current.words.length > 0) throw new ParseError("`(` after a word (a function definition?)");
			if (current.pipedInto) throw new ParseError("a pipe into a compound command");
			const end = findClosingParen(s, i + 1);
			nested.push(s.slice(i + 1, end));
			group = true;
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
			// A background job runs in a subshell and ends the command, like `;`.
			i++;
			current.subshell = true;
			current.background = true;
			endCommand(false);
			continue;
		}
		const word = readWord();
		if (!word) throw new ParseError(`an unexpected \`${c}\``);
		if (current.words.length === 0 && current.pipedInto && COMPOUND_START.has(word.text)) {
			throw new ParseError("a pipe into a compound command");
		}
		const keywords = current.keywords ?? [];
		const reserved =
			current.redirects.length === 0 &&
			current.words.length === keywords.length &&
			!HEADER_START.has(keywords[keywords.length - 1] ?? "") &&
			!word.quoted &&
			!word.dynamic &&
			RESERVED.has(word.text);
		if (reserved) current.keywords = [...keywords, word.text];
		current.words.push(word);
	}
	if (heredocs.length > 0) throw new ParseError(`a heredoc with no \`${heredocs[0].delimiter}\` line`);
	endCommand(false);
	return { commands, nested };
}

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ash", "rbash", "ksh", "mksh", "fish", "csh", "tcsh", "yash"]);
const PRIVILEGE = new Set(["sudo", "sudoedit", "doas", "su", "pkexec", "run0"]);
/** Paths a shell or `source` reads as its script from stdin. */
const STDIN_SOURCE = /^(-|\/dev\/(stdin|fd\/\d+)|\/proc\/(self|thread-self|\d+)\/fd\/\d+)$/;

/** True when a script path means stdin, after resolving `..` and a relative path. */
function stdinSource(text: string, cwd: string | undefined): boolean {
	if (STDIN_SOURCE.test(text)) return true;
	if (!isAbsolute(text) && cwd === undefined) return false;
	return STDIN_SOURCE.test(resolve(isAbsolute(text) ? "/" : (cwd as string), text));
}
/** Commands whose arguments `xargs` appends from input the guard cannot see. */
function stdinArgCommand(name: string): boolean {
	return name === "rm" || name === "git" || name === "eval" || SHELLS.has(name) || PRIVILEGE.has(name);
}
/**
 * Programs that run a command given in their arguments, which the guard does
 * not read as one (unlike the `WRAPPERS`). `flock /tmp/l git push` would
 * otherwise run `git push` unchecked.
 */
const COMMAND_RUNNERS = new Set([
	"flock",
	"watch",
	"script",
	"unbuffer",
	"chrt",
	"taskset",
	"chroot",
	"systemd-run",
	"firejail",
	"parallel",
	"strace",
	"ltrace",
]);

/** Words before the real command that the guard looks through. */
const KEYWORDS = new Set(["if", "then", "elif", "else", "do", "while", "until", "!", "{", "}"]);
const CLOSING = new Set(["fi", "done", "}", "esac"]);

/** Variables that change how the shell or a program runs another program. */
const RISKY_ENV =
	/^(BASH_ENV|ENV|SHELLOPTS|BASHOPTS|PROMPT_COMMAND|CDPATH|PATH|IFS|PS4|LD_PRELOAD|LD_LIBRARY_PATH|HOME|XDG_CONFIG_HOME|XDG_CONFIG_DIRS|GIT_CONFIG\w*|GIT_DIR|GIT_WORK_TREE|GIT_COMMON_DIR|GIT_INDEX_FILE|GIT_OBJECT_DIRECTORY|GIT_ALTERNATE_OBJECT_DIRECTORIES|GIT_EXEC_PATH|GIT_EXTERNAL_DIFF|GIT_ASKPASS|GIT_SSH|GIT_SSH_COMMAND|GIT_PAGER|GIT_EDITOR|PAGER|EDITOR|VISUAL|BASH_FUNC_.*)$/;

/** The variable name of a `NAME=value` word, including names `env` accepts (such as `BASH_FUNC_x%%`). */
function assignmentName(word: Word): string | undefined {
	const match = /^([^=\s]+)=/.exec(word.text);
	if (!match) return undefined;
	const name = match[1];
	if (name.startsWith("-") || name.startsWith("$")) return undefined;
	return name;
}

interface OptionSpec {
	shortValue: string;
	shortOptional: string;
	shortFlag: string;
	longValue: ReadonlySet<string>;
	longOptional: ReadonlySet<string>;
	longFlag: ReadonlySet<string>;
	/** Match long options by a prefix of at least 3 characters. */
	abbreviateLong?: boolean;
	/** Accept `+` options with the short-option grammar (shells). */
	plusOptions?: boolean;
	/** Keep scanning past operands and collect them (`rm`). */
	pastOperands?: boolean;
	/** Ignore a `=value` suffix on a long flag (`rm`). */
	longFlagEquals?: boolean;
	/** A value option with no next word consumes only the option (shells). */
	valueOptionalNext?: boolean;
	/** Check `--` before rejecting a dynamic option word (xargs and rm). */
	terminatorFirst?: boolean;
}

type OptionScanErrorKind = "dynamic" | "unknown-long" | "unknown-short" | "missing-long-value" | "missing-short-value";

type OptionScan =
	| {
			ok: true;
			/** Index of the first word after the scanned options. */
			next: number;
			shortFlags: string;
			longFlags: string[];
			/** Operands collected when `pastOperands` is set. */
			operands: Word[];
	  }
	| {
			ok: false;
			kind: OptionScanErrorKind;
			arg: string;
			ch?: string;
			key?: string;
	  };

interface OptionScanOwner {
	/** The command named in a missing-value message and, by default, the option label. */
	name: string;
	/** The option noun phrase; defaults to `` `${name}` option ``. */
	option?: string;
	article?: "a" | "an";
}

/** Render a failed option scan with the caller's subject; the scanner owns the branch wording. */
function diagnoseOptionScan(scan: Extract<OptionScan, { ok: false }>, owner: OptionScanOwner): string {
	const option = owner.option ?? `\`${owner.name}\` option`;
	if (scan.kind === "missing-long-value") return `\`${owner.name} ${scan.key}\` with no value`;
	if (scan.kind === "missing-short-value") return `\`${owner.name} ${scan.arg}\` with no value`;
	const lead = `${owner.article ?? "a"} ${option} the guard cannot read`;
	if (scan.kind === "unknown-long") return `${lead} (\`${scan.arg}\`)`;
	if (scan.kind === "unknown-short") return `${lead} (\`-${scan.ch}\`)`;
	return lead;
}

function spec(shortValue: string, shortFlag: string, longValue: string[] = [], longFlag: string[] = []): OptionSpec {
	return {
		shortValue,
		shortOptional: "",
		shortFlag,
		longValue: new Set(longValue),
		longOptional: new Set(),
		longFlag: new Set(longFlag),
	};
}

function matchLongOptionIn(option: string, names: ReadonlySet<string>, abbreviate: boolean): string | undefined {
	if (names.has(option)) return option;
	if (!abbreviate) return undefined;
	for (const name of names) {
		if (matchesOption(option, name)) return name;
	}
	return undefined;
}

/**
 * Scan a command's options with one shared grammar: `--` terminator, long
 * options with `=` or next-word values, optional long values, short clusters,
 * `+` options where relevant, dynamic-option denial and long abbreviations.
 * The caller supplies the option sets and words its own denials.
 */
function scanOptions(args: Word[], spec: OptionSpec): OptionScan {
	let i = 0;
	let operandsOnly = false;
	let shortFlags = "";
	const longFlags: string[] = [];
	const operands: Word[] = [];
	const fail = (kind: OptionScanErrorKind, arg: string, extra: { ch?: string; key?: string } = {}) => ({
		ok: false as const,
		kind,
		arg,
		...extra,
	});

	while (i < args.length) {
		const w = args[i];
		const a = w.text;
		if (operandsOnly) {
			operands.push(w);
			i++;
			continue;
		}
		const optionStart = spec.plusOptions ? a.startsWith("-") || a.startsWith("+") : a.startsWith("-") && a !== "-";
		if (!spec.pastOperands && !optionStart) break;
		if (spec.terminatorFirst && a === "--") {
			if (spec.pastOperands) {
				operandsOnly = true;
				i++;
				continue;
			}
			i++;
			break;
		}
		if (w.dynamic && (optionStart || (spec.pastOperands && a.startsWith("-")))) return fail("dynamic", a);
		if (a === "--") {
			if (spec.pastOperands) {
				operandsOnly = true;
				i++;
				continue;
			}
			i++;
			break;
		}
		if (!optionStart) {
			operands.push(w);
			i++;
			continue;
		}
		if (a.startsWith("--")) {
			const eq = a.indexOf("=");
			const bare = eq >= 0 ? a.slice(0, eq) : a;
			const abbreviate = spec.abbreviateLong === true;
			if (matchLongOptionIn(bare, spec.longOptional, abbreviate) !== undefined) {
				i++;
				continue;
			}
			if (matchLongOptionIn(bare, spec.longValue, abbreviate) !== undefined) {
				if (eq >= 0) {
					i++;
					continue;
				}
				if (i + 1 < args.length) {
					i += 2;
					continue;
				}
				if (spec.valueOptionalNext) {
					i++;
					continue;
				}
				return fail("missing-long-value", a, { key: a });
			}
			const flag = matchLongOptionIn(bare, spec.longFlag, abbreviate);
			if (flag !== undefined && (eq < 0 || spec.longFlagEquals)) {
				longFlags.push(flag);
				i++;
				continue;
			}
			return fail("unknown-long", a);
		}
		let takesNext = false;
		for (let j = 1; j < a.length; j++) {
			const ch = a[j];
			if (spec.shortValue.includes(ch)) {
				if (j === a.length - 1) takesNext = true;
				break;
			}
			if (spec.shortOptional.includes(ch)) continue;
			if (spec.shortFlag.includes(ch)) {
				shortFlags += ch;
				continue;
			}
			return fail("unknown-short", a, { ch });
		}
		if (takesNext) {
			if (i + 1 < args.length) {
				i += 2;
				continue;
			}
			if (spec.valueOptionalNext) {
				i++;
				continue;
			}
			return fail("missing-short-value", a);
		}
		i++;
	}
	return { ok: true, next: i, shortFlags, longFlags, operands };
}

/** Options of the wrappers the guard looks through. An option not listed is blocked. */
const WRAPPERS: Readonly<Record<string, OptionSpec>> = {
	command: spec("", "pvV"),
	builtin: spec("", "pvV"),
	exec: spec("a", "cl"),
	nohup: spec("", ""),
	setsid: spec("", "cfw", [], ["--ctty", "--fork", "--wait", "--help", "--version"]),
	env: spec("u", "i0v", ["--unset"], ["--ignore-environment", "--null", "--debug", "--list-signal-handling"]),
	nice: spec("n", "hv", ["--adjustment"], ["--help", "--version"]),
	ionice: spec("cnp", "t", ["--class", "--classdata", "--pid"], ["--help", "--version"]),
	stdbuf: spec("ioe", "", ["--input", "--output", "--error"], ["--help", "--version"]),
	timeout: spec(
		"sk",
		"",
		["--signal", "--kill-after"],
		["--preserve-status", "--foreground", "--verbose", "--help", "--version"],
	),
	time: spec("f", "pva", ["--format"], ["--portability", "--verbose", "--append", "--help", "--version"]),
	// macOS runners: each runs the command after its options. An option the
	// guard cannot read (such as `arch -arm64`) denies the command.
	caffeinate: spec("tw", "dimsu"),
	arch: spec("e", ""),
	xcrun: spec("", ""),
};

/** Drop leading options of a wrapper, or return a denial reason for an option the guard cannot read. */
function consumeWrapperOptions(rest: Word[], name: string, wrapper: OptionSpec): Word[] | string {
	const scan = scanOptions(rest, wrapper);
	if (!scan.ok) return diagnoseOptionScan(scan, { name });
	return rest.slice(scan.next);
}

/** Strip `VAR=value` words, blocking the ones that change how a program runs. */
function stripAssignments(rest: Word[]): Word[] | string {
	let out = rest;
	while (out.length > 0) {
		const name = assignmentName(out[0]);
		if (!name) break;
		if (RISKY_ENV.test(name)) return `an environment assignment \`${name}=\` that can change how a program runs`;
		out = out.slice(1);
	}
	return out;
}

/** The command name of a word, in lower case: the macOS file system finds `GIT` as `git`. */
function basename(word: string): string {
	const index = word.lastIndexOf("/");
	return (index >= 0 ? word.slice(index + 1) : word).toLowerCase();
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
	/** Set when `git push` of a named branch to a named remote is allowed (see `checkBranchPush`). */
	push: PushPolicy | undefined;
}

const MAX_DEPTH = 8;

/**
 * The one gate for a nested command: bounds the nesting, copies the shell state
 * with one more depth, and hands the copy to `run`. A foreground `eval` sets
 * `shareCwd` so its `cd` moves this shell, as bash does.
 */
function checkNested(
	state: ShellState,
	run: (nested: ShellState) => GuardVerdict,
	options: { shareCwd?: boolean } = {},
): GuardVerdict {
	if (state.depth >= MAX_DEPTH) return deny("commands nested too deep");
	const nested: ShellState = { ...state, depth: state.depth + 1 };
	const verdict = run(nested);
	if (options.shareCwd) state.cwd = nested.cwd;
	return verdict;
}

/** Skip `VAR=value` words and the wrappers that run the next word as a command. */
function unwrap(words: Word[]): Word[] | string {
	let rest = words;
	// After `env`, `nohup`, `timeout` and the like, the command is a program, not a
	// builtin: an external `cd` does not move this shell, so the guard must not follow it.
	let external = false;
	for (;;) {
		while (rest.length > 0 && (KEYWORDS.has(rest[0].text) || CLOSING.has(rest[0].text))) rest = rest.slice(1);
		const stripped = stripAssignments(rest);
		if (typeof stripped === "string") return stripped;
		rest = stripped;
		if (rest.length === 0) return rest;
		if (rest[0].dynamic) return rest;
		const name = basename(rest[0].text);
		const wrapper = WRAPPERS[name];
		if (!wrapper) return external && (name === "cd" || name === "pushd" || name === "popd") ? [] : rest;
		if (name !== "command" && name !== "builtin") external = true;
		rest = rest.slice(1);
		if (name === "timeout") {
			const out = consumeWrapperOptions(rest, name, wrapper);
			if (typeof out === "string") return out;
			rest = out.slice(1); // the duration operand
			continue;
		}
		if (name === "nice") {
			while (rest.length > 0 && /^-\d+$/.test(rest[0].text)) rest = rest.slice(1);
		}
		if (name === "env") {
			for (;;) {
				const strippedEnv = stripAssignments(rest);
				if (typeof strippedEnv === "string") return strippedEnv;
				rest = strippedEnv;
				if (rest.length === 0 || !rest[0].text.startsWith("-") || rest[0].text === "-") break;
				const out = consumeWrapperOptions(rest, name, wrapper);
				if (typeof out === "string") return out;
				rest = out;
			}
			continue;
		}
		const out = consumeWrapperOptions(rest, name, wrapper);
		if (typeof out === "string") return out;
		rest = out;
	}
}

/**
 * git config keys that can make git run a program or another git subcommand:
 * aliases, included files, hooks, pagers, editors, diff/filter/merge drivers,
 * credential helpers, transport rules (`protocol.ext.allow` lets an `ext::` URL
 * run a shell command) and the other command-launching keys. Checked in
 * `git -c`, `git config` and the `GIT_CONFIG_*` environment variables.
 */
const RISKY_GIT_CONFIG_KEY =
	/^(alias\.|include\.|includeif\.|core\.(hookspath|pager|fsmonitor|sshcommand|editor|askpass|gitproxy|worktree|alternaterefscommand)|diff\.|difftool\.|pager\.|filter\.|credential\.|sequence\.editor|clean\.requireforce|gpg\.|merge\.|mergetool\.|remote\..*\.(uploadpack|receivepack)|protocol\.|uploadpack\.|receive\.|transfer\.|ssh\.)/i;

/**
 * git config keys that change where a push goes: a remote's URL or push URL, its
 * push refspec mapping, and `url.<base>.insteadOf` / `pushInsteadOf` rewrites. A
 * guard that lets a branch push through must not let the target move under it.
 */
const PUSH_TARGET_GIT_CONFIG_KEY = /^(remote\..*\.(url|pushurl|push)$|url\.)/i;

/** True when a `git config` call writes. A read names `--get…`, `--list` or a read subcommand. */
function gitConfigWrites(args: readonly string[], optionArgs: readonly string[] = args): boolean {
	// Write flags come first: `--unset-all user.name` has one operand but writes.
	// A long-option abbreviation counts too (`git config --unse …`).
	const WRITE_OPTIONS = [
		"--add",
		"--unset",
		"--unset-all",
		"--replace-all",
		"--rename-section",
		"--remove-section",
		"--edit",
	];
	if (optionArgs.some((a) => a === "-e" || WRITE_OPTIONS.some((o) => matchesOption(a, o)))) return true;
	const READS = new Set(["--get", "--get-all", "--get-regexp", "--get-urlmatch", "-l", "--list", "get", "list"]);
	if (optionArgs.some((a) => READS.has(a))) return false;
	const optionOperands = optionArgs.filter((a) => !a.startsWith("-"));
	const subcommands = new Set(["set", "unset", "rename-section", "remove-section", "edit"]);
	if (subcommands.has(optionOperands[0] ?? "")) return true;
	// `git config <name>` with one operand reads; `git config <name> <value>` writes.
	// Everything after `--` is positional and counts as an operand.
	const after = optionArgs.length < args.length ? args.slice(optionArgs.length + 1) : [];
	return optionOperands.length + after.length >= 2;
}

/** git global options that take the next word as their value. */
const GIT_GLOBAL_VALUE = new Set(["--git-dir", "--work-tree", "--namespace", "--super-prefix"]);
/** git global options that take no value. `-p` / `--paginate` is absent on purpose. */
const GIT_GLOBAL_FLAGS = new Set([
	"--no-pager",
	"--bare",
	"--no-replace-objects",
	"--literal-pathspecs",
	"--glob-pathspecs",
	"--noglob-pathspecs",
	"--icase-pathspecs",
	"--no-optional-locks",
	"--version",
	"--help",
	"-h",
	"-v",
]);
/** Pathspecs that name the whole working tree. */
const WHOLE_TREE = new Set([
	".",
	"./",
	":/",
	":/.",
	":/*",
	"*",
	":(top)",
	":(top).",
	"./*",
	".*",
	"./.*",
	"**",
	":(glob)**",
]);

/**
 * True when `arg` is `option` or `option=value`. A GNU long option also matches
 * a prefix of at least 3 characters (`--out` for `--output`); the allowlist
 * blocks any match, so the prefix rule is enough. A one-letter option also
 * matches a cluster of short options that holds its letter (`-no`, `-ofile`).
 * The deny-list rules and the read-only bash guard share this matcher.
 */
export function matchesOption(arg: string, option: string): boolean {
	if (arg === option || arg.startsWith(`${option}=`)) return true;
	if (option.startsWith("--")) {
		const name = arg.split("=")[0];
		if (name.startsWith("--") && name.length >= 3 && option.startsWith(name)) return true;
	}
	const isShort = option.length === 2 && option[0] === "-" && option[1] !== "-";
	return isShort && /^-[^-]/.test(arg) && arg.includes(option[1]);
}

function wholeTreePath(text: string): boolean {
	return WHOLE_TREE.has(text) || /^((\.\/)?\*|\.?\*\/\*)$/.test(text);
}

/** The branches a push may not reach when the consumer names none. */
export const DEFAULT_PROTECTED_BRANCHES: readonly string[] = ["main", "master"];

/** What `checkBranchPush` needs: the compiled protected-branch patterns. */
interface PushPolicy {
	protectedBranches: readonly RegExp[];
}

/**
 * `git remote` subcommands that add a remote, change where one points, or move the
 * recorded default branch (`set-head`) that `checkBranchPush` protects.
 */
const REMOTE_WRITES: ReadonlySet<string> = new Set(["add", "set-url", "rename", "set-head"]);

/** A protected-branch pattern as a whole-name, case-insensitive regex: `*` matches anything. */
function branchPattern(pattern: string): RegExp {
	const body = pattern
		.split("*")
		.map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
		.join(".*");
	return new RegExp(`^${body}$`, "i");
}

/** The common git folder of the repository at `root`: `.git`, or the one a worktree's `.git` file names. */
function gitCommonDir(root: string): string | undefined {
	const dotGit = join(root, ".git");
	try {
		let gitDir = dotGit;
		if (lstatSync(dotGit).isFile()) {
			const match = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, "utf8"));
			if (!match) return undefined;
			gitDir = resolve(root, match[1].trim());
		}
		const commonFile = join(gitDir, "commondir");
		return existsSync(commonFile) ? resolve(gitDir, readFileSync(commonFile, "utf8").trim()) : gitDir;
	} catch {
		return undefined;
	}
}

/**
 * The default branch of `remote` as the clone recorded it in `refs/remotes/<remote>/HEAD`,
 * or undefined when that ref is missing or not symbolic. `remote` is a checked name, so
 * it cannot leave the refs folder.
 */
function remoteDefaultBranch(root: string, remote: string): string | undefined {
	const common = gitCommonDir(root);
	if (!common) return undefined;
	try {
		const text = readFileSync(join(common, "refs", "remotes", remote, "HEAD"), "utf8");
		const prefix = `ref: refs/remotes/${remote}/`;
		const line = text.trim();
		return line.startsWith(prefix) ? line.slice(prefix.length) : undefined;
	} catch {
		return undefined;
	}
}
/** `git push` options that take no value and cannot widen what is pushed. */
const PUSH_LONG_FLAGS: ReadonlySet<string> = new Set([
	"--set-upstream",
	"--verbose",
	"--quiet",
	"--dry-run",
	"--progress",
	"--no-progress",
	"--porcelain",
	"--atomic",
]);
/** Short `git push` flags allowed alone or in a cluster: `-u`, `-v`, `-q`, `-n`. */
const PUSH_SHORT_FLAGS = /^-[uvqn]+$/;
/** A remote given by name; a URL or path names a repo the guard cannot see. */
const REMOTE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * The branch a push destination names, or undefined when it is not a branch the
 * guard can name. Git resolves a bare `heads/x` through `refs/heads/x`.
 */
function pushedBranch(dst: string): string | undefined {
	if (dst.startsWith("refs/heads/")) return dst.slice("refs/heads/".length);
	if (dst.startsWith("refs/")) return undefined;
	if (dst.startsWith("heads/")) return dst.slice("heads/".length);
	return dst;
}

/**
 * `git push` with an explicit remote and at least one explicit refspec, where each
 * destination is a branch that is not protected: no protected pattern matches it and it
 * is not the remote's default branch. Blocked: no refspec (git picks the
 * branch from config), `HEAD`/`@` without a destination, force (`--force`, `-f`,
 * `--force-with-lease`, a `+` refspec), deletes (`--delete`, `:dst`), `--all`,
 * `--mirror`, `--tags`, a pattern refspec, a remote given as a URL or path, and any
 * option outside the allowlist (abbreviations included).
 */
function checkBranchPush(words: readonly Word[], root: string, policy: PushPolicy): GuardVerdict {
	const positional: string[] = [];
	let afterTerminator = false;
	for (let i = 0; i < words.length; i++) {
		const w = words[i];
		if (w.dynamic || w.glob) return deny("a `git push` argument the guard cannot read");
		const a = w.text;
		if (afterTerminator || !a.startsWith("-") || a === "-") {
			positional.push(a);
			continue;
		}
		if (a === "--") {
			afterTerminator = true;
			continue;
		}
		if (PUSH_LONG_FLAGS.has(a) || PUSH_SHORT_FLAGS.test(a)) continue;
		if (a === "-o" || a === "--push-option") {
			const value = words[i + 1];
			if (!value || value.dynamic) return deny(`\`git push ${a}\` with a value the guard cannot read`);
			i++;
			continue;
		}
		if (a.startsWith("--push-option=") || /^-o./.test(a)) continue;
		return deny(`\`git push ${a}\` is not allowed; only a plain push of a branch other than main`);
	}
	const [remote, ...refspecs] = positional;
	if (remote === undefined || refspecs.length === 0) {
		return deny("`git push` without an explicit remote and branch; name both, as in `git push origin <branch>`");
	}
	if (!REMOTE_NAME.test(remote)) return deny(`\`git push ${remote}\`: push to a named remote, not a URL or path`);
	const defaultBranch = remoteDefaultBranch(root, remote);
	const isProtected = (branch: string): boolean =>
		(defaultBranch !== undefined && branch.toLowerCase() === defaultBranch.toLowerCase()) ||
		policy.protectedBranches.some((re) => re.test(branch));
	for (const spec of refspecs) {
		if (spec.startsWith("+")) return deny(`\`git push ${spec}\` force-pushes`);
		if (/[*?[]/.test(spec)) return deny(`\`git push ${spec}\`: a pattern refspec can match a protected branch`);
		const colon = spec.indexOf(":");
		const src = colon < 0 ? spec : spec.slice(0, colon);
		const dst = colon < 0 ? spec : spec.slice(colon + 1);
		if (src === "") return deny(`\`git push ${spec}\` deletes a remote branch`);
		if (dst === "" || (colon < 0 && (src === "HEAD" || src === "@"))) {
			return deny(`\`git push ${spec}\` does not name the destination branch; write \`HEAD:<branch>\``);
		}
		const branch = pushedBranch(dst);
		if (branch === undefined) return deny(`\`git push ${spec}\`: only a branch may be pushed`);
		if (isProtected(branch)) {
			return deny(`\`git push\` to \`${branch}\` is blocked; the user pushes the protected branch`);
		}
	}
	return ALLOW;
}

function checkGit(args: Word[], state: ShellState): GuardVerdict {
	let i = 0;
	// `-C`, `--git-dir`, `--work-tree` move the repo the command acts on.
	let relocated = false;
	while (i < args.length && args[i].text.startsWith("-")) {
		const arg = args[i];
		const a = arg.text;
		if (arg.dynamic) return deny("a git option the guard cannot read");
		// `-c key=value`, `-ckey=value`, `--config-env key=env` and `--config-env=key=env`.
		let opt: string | undefined;
		let value: Word | undefined;
		let next = i + 1;
		if (a === "-c" || a === "--config-env") {
			opt = a;
			value = args[i + 1];
			next = i + 2;
		} else if (/^-c[^-]/.test(a)) {
			opt = "-c";
			value = { ...arg, text: a.slice(2) };
		} else if (a.startsWith("--config-env=")) {
			opt = "--config-env";
			value = { ...arg, text: a.slice("--config-env=".length) };
		}
		if (opt) {
			if (!value || value.dynamic) return deny(`\`git ${opt}\` with a value the guard cannot read`);
			const key = value.text.split("=")[0];
			if (RISKY_GIT_CONFIG_KEY.test(key)) return deny(`\`git ${opt} ${key}\` can make git run any command`);
			if (PUSH_TARGET_GIT_CONFIG_KEY.test(key))
				return deny(`\`git ${opt} ${key}\` can point a push at another repository`);
			i = next;
			continue;
		}
		if (a === "-C" || GIT_GLOBAL_VALUE.has(a)) {
			if (!args[i + 1]) return deny(`\`git ${a}\` with no value`);
			if (a === "-C" || a === "--git-dir" || a === "--work-tree") relocated = true;
			i += 2;
			continue;
		}
		if (/^-C./.test(a) || GIT_GLOBAL_VALUE.has(a.split("=")[0]) || GIT_GLOBAL_FLAGS.has(a)) {
			const key = a.split("=")[0];
			if (/^-C./.test(a) || key === "--git-dir" || key === "--work-tree") relocated = true;
			i++;
			continue;
		}
		return deny(`git option \`${a}\` is not allowed`);
	}
	const sub = args[i];
	if (!sub) return ALLOW;
	if (sub.dynamic) return deny("a git subcommand the guard cannot read");
	const restWords = args.slice(i + 1);
	const rest = restWords.map((w) => w.text);
	const anyDynamic = restWords.some((w) => w.dynamic);
	// Option checks only look before the first `--`; after it every word is positional.
	const terminator = rest.indexOf("--");
	const optionRest = terminator < 0 ? rest : rest.slice(0, terminator);
	switch (sub.text) {
		case "send-pack":
		case "http-push":
			return deny(`\`git ${sub.text}\` pushes to a remote; the user runs it, not the agent`);
		case "submodule":
			// `foreach` runs a shell command in each submodule, outside this guard.
			if (rest.includes("foreach")) return deny("`git submodule foreach` runs a command the guard cannot check");
			return ALLOW;
		case "rebase":
			// `-x <cmd>` / `--exec <cmd>` runs a shell command after each commit.
			if (optionRest.some((a) => a === "--exec" || a.startsWith("--exec=") || /^-[a-zA-Z]*x/.test(a)))
				return deny("`git rebase --exec` runs a command the guard cannot check");
			return ALLOW;
		case "bisect":
			if (rest[0] === "run") return deny("`git bisect run` runs a command the guard cannot check");
			return ALLOW;
		case "subtree":
			if (rest.includes("push"))
				return deny("`git subtree push` pushes to a remote; the user runs it, not the agent");
			return ALLOW;
		case "push":
			if (!state.push) return deny("`git push` publishes commits; the user runs it, not the agent");
			if (relocated)
				return deny(
					"`git push` with `-C`, `--git-dir` or `--work-tree` acts on a repository the guard cannot read",
				);
			return checkBranchPush(restWords, state.root, state.push);
		case "symbolic-ref":
		case "update-ref": {
			// Plumbing that could rewrite `refs/remotes/<remote>/HEAD`, the default branch a push protects.
			if (anyDynamic) return deny(`a \`git ${sub.text}\` argument the guard cannot read`);
			const ref = rest.find((a) => a.startsWith("refs/remotes/") || a === "--stdin");
			return ref ? deny(`\`git ${sub.text} ${ref}\` can move a remote's recorded default branch`) : ALLOW;
		}
		case "remote": {
			// `git remote` and `git remote -v` list; the subcommand is the first operand.
			const op = restWords.find((w) => !w.text.startsWith("-"));
			if (op?.dynamic) return deny("a `git remote` subcommand the guard cannot read");
			return op && REMOTE_WRITES.has(op.text)
				? deny(`\`git remote ${op.text}\` can point a push at another repository`)
				: ALLOW;
		}
		case "config": {
			if (!gitConfigWrites(rest, optionRest)) return ALLOW;
			if (relocated) return deny("`git config` with `-C`, `--git-dir` or `--work-tree` writes outside the project");
			if (anyDynamic) return deny("a `git config` write the guard cannot read");
			if (optionRest.some((a) => matchesOption(a, "--rename-section") || a === "rename-section")) {
				return deny("`git config --rename-section` can turn a harmless key into an alias");
			}
			const key = rest.find((w) => RISKY_GIT_CONFIG_KEY.test(w));
			if (key) return deny(`\`git config ${key}\` can make git run any command (an alias can be \`push\`)`);
			const target = rest.find((w) => PUSH_TARGET_GIT_CONFIG_KEY.test(w));
			if (target) return deny(`\`git config ${target}\` can point a push at another repository`);
			if (
				optionRest.some(
					(a) =>
						matchesOption(a, "--global") ||
						matchesOption(a, "--system") ||
						matchesOption(a, "--file") ||
						a === "-f" ||
						/^-f./.test(a),
				)
			) {
				return deny("`git config` writes outside the project");
			}
			return ALLOW;
		}
		case "reset":
			return optionRest.some((a) => matchesOption(a, "--hard"))
				? deny("`git reset --hard` discards uncommitted work")
				: ALLOW;
		case "clean":
			return optionRest.some((a) => matchesOption(a, "--force") || hasShortFlag(a, "f"))
				? deny("`git clean -f` deletes untracked files")
				: ALLOW;
		case "checkout":
		case "restore": {
			if (anyDynamic) return deny(`a \`git ${sub.text}\` argument the guard cannot read`);
			if (sub.text === "checkout" && optionRest.some((a) => matchesOption(a, "--force") || hasShortFlag(a, "f"))) {
				return deny("`git checkout -f` discards uncommitted work");
			}
			const whole = rest.find(wholeTreePath);
			if (whole !== undefined) {
				return deny(`\`git ${sub.text} ${whole}\` discards uncommitted work in the whole tree`);
			}
			// Git expands `*`, `?` and `[` itself, so quoting them in the shell does not make them literal.
			const glob = restWords.find((w) => !w.text.startsWith("-") && (w.glob || /[*?[]/.test(w.text)));
			return glob ? deny(`\`git ${sub.text} ${glob.text}\`: a glob pathspec can discard uncommitted work`) : ALLOW;
		}
		default:
			return ALLOW;
	}
}

const RM_LONG = new Set([
	"--force",
	"--interactive",
	"--one-file-system",
	"--no-preserve-root",
	"--preserve-root",
	"--recursive",
	"--dir",
	"--verbose",
	"--help",
	"--version",
]);

const RM_SPEC: OptionSpec = {
	shortValue: "",
	shortOptional: "",
	shortFlag: "fidvIrR",
	longValue: new Set(),
	longOptional: new Set(),
	longFlag: RM_LONG,
	abbreviateLong: true,
	pastOperands: true,
	longFlagEquals: true,
	terminatorFirst: true,
};

function checkRm(args: Word[], state: ShellState): GuardVerdict {
	const scan = scanOptions(args, RM_SPEC);
	if (!scan.ok) return deny(diagnoseOptionScan(scan, { name: "rm", article: "an" }));
	const recursive = scan.longFlags.includes("--recursive") || /[rR]/.test(scan.shortFlags);
	for (const operand of scan.operands) {
		const label = operand.text;
		const subject = `\`rm ${label}\``;
		if (isTempRmTarget(operand, state.root)) continue;
		const verdict = checkPathPolicy({
			root: state.root,
			cwd: state.cwd,
			subject,
			word: operand,
			globParent: true,
			beforeResolve: (text) =>
				recursive && text.split(/[/\\]/).includes("..") ? `${subject}: a path with \`..\`` : undefined,
			beforeCommon: (path) => {
				if (recursive && (path === "/" || path === homedir())) return `${subject}: \`${path}\``;
				if (recursive && path === state.root) return `${subject}: the project root`;
				return undefined;
			},
			afterGlob: (dir, segment) => {
				// Check the folder above the first glob segment. A bare wildcard there
				// (`*`, `.*`) removes everything in that folder.
				if (dir === state.root && globMatches(segment, ".git")) return `${subject}: ${GIT_DIR_REASON}`;
				if (recursive && /^\.?\*+$/.test(segment) && dir === state.root) {
					return `${subject}: everything in the project root`;
				}
				return undefined;
			},
		});
		if (!verdict.ok) return verdict;
	}
	return ALLOW;
}

/** Check a path that a command writes: a redirect target or a `tee` file. */
function checkWriteTarget(target: Word, state: ShellState, what: string): GuardVerdict {
	// The shell expands a glob before the write, so `.gi?/config` can name `.git/config`.
	if (target.glob && /[*?[]/.test(target.text)) {
		return deny(`${what} \`${target.text}\`: a glob the guard cannot resolve`);
	}
	const verdict = checkPathPolicy({
		root: state.root,
		cwd: state.cwd,
		subject: `${what} \`${target.text}\``,
		word: target,
		safeWrite: true,
	});
	return verdict.ok ? ALLOW : verdict;
}

/**
 * Programs that write the files named in their operands. Only `.git/` is
 * checked for them: a write there (`cp x .git/config`) can set a push refspec
 * or a hook and so undo the push rules. Any other destination is left alone,
 * as for every command the guard has no rule for.
 */
const FILE_WRITERS = new Set(["cp", "mv", "install", "ln", "truncate", "dd", "rsync"]);
/** Programs that write their file operands only with `-i` (in place). */
const IN_PLACE_EDITORS = new Set(["sed", "perl", "ruby"]);

/**
 * Option letters, per in-place editor, that take a value: a switch cluster is
 * read up to one of them, so `perl -Mstrict` or `ruby -ruri` is not `-i`.
 */
const VALUE_LETTERS: Record<string, string> = { sed: "efl", perl: "MmIeEdDCFx0l", ruby: "rIeECxFKTW0l" };

/** Whether an in-place editor's arguments ask for an in-place edit. */
function editsInPlace(name: string, args: Word[]): boolean {
	const stop = VALUE_LETTERS[name] ?? "";
	for (const { text } of args) {
		if (text === "--") break;
		if (text.startsWith("--in-place")) return true;
		if (!/^-[^-]/.test(text)) continue;
		for (const letter of text.slice(1)) {
			if (letter === "i") return true;
			if (stop.includes(letter)) break;
		}
	}
	return false;
}

/** `rsync` options that take the next word as their value. */
const RSYNC_VALUE_OPTIONS = new Set([
	"-e",
	"-f",
	"-T",
	"--rsh",
	"--filter",
	"--exclude",
	"--include",
	"--exclude-from",
	"--include-from",
	"--files-from",
	"--log-file",
	"--password-file",
	"--compare-dest",
	"--copy-dest",
	"--link-dest",
	"--backup-dir",
	"--partial-dir",
	"--temp-dir",
	"--chmod",
	"--chown",
	"--rsync-path",
]);

/**
 * `ln -s` to the project root, a folder above it or a path outside it makes a
 * path inside the root that leads out: `ln -s .. up && rm -rf up/x`. The guard
 * resolves paths before they exist, so it cannot follow the new link later.
 * A link target is relative to the link's folder, not to the shell's.
 */
function checkSymlinkTarget(args: Word[], state: ShellState): GuardVerdict {
	const symbolic = args.some((a) => a.text === "--symbolic" || (/^-[a-zA-Z]+$/.test(a.text) && a.text.includes("s")));
	if (!symbolic) return ALLOW;
	const operands = args.filter((a) => !a.text.startsWith("-") || a.dynamic);
	if (operands.length === 0) return ALLOW;
	const base = state.cwd ?? state.root;
	const link = operands.length > 1 ? operands[operands.length - 1] : undefined;
	const linkDir = link && !link.dynamic ? dirname(resolveReal(base, expandHomeWord(link))) : base;
	for (const src of operands.length > 1 ? operands.slice(0, -1) : operands) {
		if (src.dynamic) return deny("`ln -s` to a path the guard cannot read");
		const target = resolveReal(linkDir, expandHomeWord(src));
		if (target === state.root || !isInside(state.root, target)) {
			return deny(`\`ln -s ${src.text}\`: a link to the project root or outside it`);
		}
	}
	return ALLOW;
}

/** Deny a write into `.git/` by a file writer or an in-place editor; allow anything else. */
function checkGitDirOperands(name: string, args: Word[], state: ShellState): GuardVerdict {
	const inPlace = IN_PLACE_EDITORS.has(name);
	if (!FILE_WRITERS.has(name) && !inPlace) return ALLOW;
	if (inPlace && !editsInPlace(name, args)) return ALLOW;
	// `cp`, `install`, `ln` and `rsync` write only their destination: the last
	// operand, or the value of `-t` / `--target-directory` (`-t` is `--times`
	// for rsync). A source is read, and so is the value of an rsync option.
	let targets = args;
	if (name === "cp" || name === "install" || name === "ln" || name === "rsync") {
		const t = name === "rsync" ? -1 : args.findIndex((a) => a.text === "-t");
		const operands = args.filter(
			(a, i) =>
				(!a.text.startsWith("-") || a.dynamic) &&
				!(name === "rsync" && i > 0 && RSYNC_VALUE_OPTIONS.has(args[i - 1].text)),
		);
		targets = [
			...args.filter((a) => a.text.startsWith("--target-directory=")),
			...(t >= 0 && args[t + 1] ? [args[t + 1]] : operands.slice(-1)),
		];
	}
	for (const arg of targets) {
		if (arg.dynamic) {
			if (/(^|\/)\.git(\/|$)/i.test(arg.text)) return deny(`\`${name}\` of a path the guard cannot read`);
			continue;
		}
		let text = arg.text;
		if (name === "dd") {
			if (!text.startsWith("of=")) continue;
			text = text.slice(3);
		} else if (text.startsWith("-")) {
			const eq = text.indexOf("=");
			if (eq < 0) continue;
			text = text.slice(eq + 1); // `--target-directory=.git`
		}
		if (unknownTilde(arg)) continue;
		const expanded = expandHomeWord({ ...arg, text });
		if (!isAbsolute(expanded) && state.cwd === undefined) {
			if (/(^|\/)\.git(\/|$)/i.test(expanded)) return deny(`\`${name}\` into ${GIT_DIR_REASON}`);
			continue;
		}
		const path = resolveReal(state.cwd ?? "/", expanded);
		if (isInsideGitDir(state.root, path)) return deny(`\`${name}\` to \`${arg.text}\`: ${GIT_DIR_REASON}`);
	}
	return ALLOW;
}

/** True when a shell glob segment can match `name`. An unreadable pattern returns true, so the guard fails closed. */
function globMatches(pattern: string, name: string): boolean {
	if (!/[*?[]/.test(pattern)) return pattern === name;
	let rx = "^";
	for (let i = 0; i < pattern.length; i++) {
		const ch = pattern[i];
		if (ch === "*") {
			rx += ".*";
		} else if (ch === "?") {
			rx += ".";
		} else if (ch === "[") {
			let end = i + 1;
			if (pattern[end] === "!" || pattern[end] === "^") end++;
			if (pattern[end] === "]") return true;
			while (end < pattern.length && pattern[end] !== "]") end++;
			if (end >= pattern.length) return true;
			let body = pattern.slice(i + 1, end);
			const negated = body.startsWith("!") || body.startsWith("^");
			if (negated) body = body.slice(1);
			if (body === "" || body.includes("[") || body.includes("\\")) return true;
			rx += `[${negated ? "^" : ""}${body}]`;
			i = end;
		} else {
			rx += ch.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
		}
	}
	try {
		return new RegExp(`${rx}$`).test(name);
	} catch {
		return true;
	}
}

const GIT_DIR_REASON = "a file in `.git/` (its config can define an alias, its hooks run on commit)";

/** True when `path` is in the root's `.git` folder. */
/**
 * True for `<root>/.git` and below. The `.git` segment is matched in any case:
 * on the default case-insensitive file systems of macOS and Windows, `.GIT/config`
 * is `.git/config`.
 */
function isInsideGitDir(root: string, path: string): boolean {
	if (isInside(join(root, ".git"), path)) return true;
	if (!isInside(root, path)) return false;
	const first = relative(root, path).split(sep)[0] ?? "";
	return first.toLowerCase() === ".git";
}

const XARGS_LONG_VALUE = new Set([
	"--arg-file",
	"--delimiter",
	"--max-args",
	"--max-procs",
	"--max-chars",
	"--process-slot-var",
]);
/** xargs long options whose value is optional and is accepted only as `--opt=value`. */
const XARGS_LONG_OPTIONAL = new Set(["--eof", "--replace", "--max-lines"]);
const XARGS_LONG_FLAG = new Set([
	"--null",
	"--no-run-if-empty",
	"--interactive",
	"--verbose",
	"--exit",
	"--open-tty",
	"--show-limits",
	"--help",
	"--version",
]);
const XARGS_SHORT_VALUE = "nIPLdEsa";
const XARGS_SHORT_OPTIONAL = "eil";
const XARGS_SHORT_FLAG = "0prtxo";

const XARGS_SPEC: OptionSpec = {
	shortValue: XARGS_SHORT_VALUE,
	shortOptional: XARGS_SHORT_OPTIONAL,
	shortFlag: XARGS_SHORT_FLAG,
	longValue: XARGS_LONG_VALUE,
	longOptional: XARGS_LONG_OPTIONAL,
	longFlag: XARGS_LONG_FLAG,
	terminatorFirst: true,
};

/** The index of the command `xargs` runs, or a denial reason for an option the guard cannot read. */
function xargsTargetIndex(args: Word[]): number | string {
	const scan = scanOptions(args, XARGS_SPEC);
	if (!scan.ok) return diagnoseOptionScan(scan, { name: "xargs", article: "an" });
	return scan.next;
}

/** The replace marker of an `xargs` call (`-I @`, `-J @`, `-i`, `--replace`), if any. */
function xargsReplaceMarker(options: readonly Word[]): string | undefined {
	for (let i = 0; i < options.length; i++) {
		const t = options[i].text;
		if (t === "-I" || t === "-J") return options[i + 1]?.text || undefined;
		if (/^-[IJ]./.test(t)) return t.slice(2);
		if (t === "-i" || t === "--replace") return "{}";
		if (t.startsWith("-i")) return t.slice(2);
		if (t.startsWith("--replace=")) return t.slice("--replace=".length) || "{}";
	}
	return undefined;
}

function checkXargs(args: Word[], state: ShellState): GuardVerdict {
	const at = xargsTargetIndex(args);
	if (typeof at === "string") return deny(at);
	const unwrappedRaw = unwrap(args.slice(at));
	if (typeof unwrappedRaw === "string") return deny(`\`xargs\`: ${unwrappedRaw}`);
	// `-I @` (also `-J`, `-i`, `--replace`) puts each input line where the marker
	// is, so a word with the marker is a path the guard cannot see.
	const marker = xargsReplaceMarker(args.slice(0, at));
	const unwrapped = marker
		? unwrappedRaw.map((w) => (w.text.includes(marker) ? { ...w, dynamic: true } : w))
		: unwrappedRaw;
	const target = unwrapped[0];
	if (!target) return ALLOW;
	if (target.dynamic || target.glob) return deny("`xargs` with a command the guard cannot read");
	let name = basename(target.text);
	if (name === "busybox") {
		const applet = unwrapped[1];
		if (!applet) return deny("`xargs busybox`: the applet comes from input the guard cannot see");
		if (applet.dynamic) return deny("`xargs busybox` with an applet the guard cannot read");
		if (applet.text.startsWith("-")) {
			return deny(`\`xargs busybox ${applet.text}\`: a busybox option the guard cannot read`);
		}
		name = basename(applet.text);
	}
	if (stdinArgCommand(name)) {
		return deny(`\`xargs ${name}\` runs \`${name}\` on input the guard cannot see`);
	}
	return checkNested(state, (nested) =>
		checkSimpleCommand({ words: unwrapped, redirects: [], pipedInto: false, subshell: false, heredocs: [] }, nested),
	);
}

type ShellScriptResult =
	| { kind: "script"; script: Word | undefined }
	| { kind: "stdin" }
	| { kind: "file"; file: Word }
	| { kind: "deny"; reason: string };

const SHELL_SHORT_FLAGS = "abefhijklmnpqrstuvxBCDEHPT";

const SHELL_SPEC: OptionSpec = {
	shortValue: "oO",
	shortOptional: "",
	// `c` and `s` are read from the recorded short flags to choose the script mode.
	shortFlag: `c${SHELL_SHORT_FLAGS}`,
	longValue: new Set(["--rcfile", "--init-file"]),
	longOptional: new Set(),
	longFlag: new Set(["--posix", "--verbose", "--login", "--restricted", "--help", "--version", "--debugger"]),
	plusOptions: true,
	valueOptionalNext: true,
};

/**
 * What a shell runs: the script of `sh -c '…'`, a script file, or stdin. Option
 * values (`-o pipefail`, `--rcfile file`) are consumed here, so a value is
 * never mistaken for the script file.
 */
function shellScript(args: Word[]): ShellScriptResult {
	const scan = scanOptions(args, SHELL_SPEC);
	if (!scan.ok) {
		return {
			kind: "deny",
			reason: diagnoseOptionScan(scan, { name: "shell", option: "shell option" }),
		};
	}
	const commandMode = scan.shortFlags.includes("c");
	const readStdin = scan.shortFlags.includes("s");
	// The script of `-c` is the first non-option argument, after any further
	// options and `--` (`bash -c -- 'git push'`).
	const first = args[scan.next];
	if (commandMode) return { kind: "script", script: first };
	if (readStdin || !first) return { kind: "stdin" };
	return { kind: "file", file: first };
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
	// `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.p …`: git reads config from these
	// variables, alias included. Only the assignments before the command count;
	// the same names as arguments to `echo` or `grep` are plain words. `env …`
	// and `export …` are covered by the wrapper and assignment rules.
	let assignments = 0;
	while (assignments < cmd.words.length && assignmentName(cmd.words[assignments])) assignments++;
	const gitEnv = cmd.words.slice(0, assignments).find((w) => /^GIT_CONFIG\w*(=|$)/.test(w.text));
	if (gitEnv) return deny(`\`${gitEnv.text.split("=")[0]}\` sets git config, which can define an alias`);
	const unwrapped = unwrap(cmd.words);
	if (typeof unwrapped === "string") return deny(unwrapped);
	const words = unwrapped;
	if (words.length === 0) return ALLOW;
	const head = words[0];
	if (head.dynamic || (head.glob && head.text !== "["))
		return deny(`a command name the guard cannot read (\`${head.text}\`)`);
	const name = basename(head.text);
	const args = words.slice(1);

	if (PRIVILEGE.has(name)) return deny(`\`${name}\` runs commands as another user`);
	if (COMMAND_RUNNERS.has(name)) return deny(`\`${name}\` runs another command the guard does not read`);
	// `git-push` (a git-core binary on the PATH or by its full path) is `git push`.
	if (name.startsWith("git-") && name.length > 4) {
		const sub: Word = { ...head, text: name.slice(4) };
		return checkGit([sub, ...args], state);
	}
	if (name === "function" || name === "coproc") return deny(`a ${name} definition the guard cannot check`);
	if (["export", "declare", "typeset", "readonly", "local"].includes(name)) {
		for (const arg of args) {
			if (arg.dynamic) return deny(`\`${name}\` of a name the guard cannot read`);
			if (arg.text.startsWith("-")) continue;
			// A bare name (`export BASH_ENV` after `printf -v BASH_ENV …`) sets the
			// attribute on a variable that already exists.
			const varName = assignmentName(arg) ?? (/^[A-Za-z_][A-Za-z0-9_]*$/.test(arg.text) ? arg.text : undefined);
			if (varName && RISKY_ENV.test(varName)) {
				return deny(`\`${name} ${varName}\` can change how a program runs`);
			}
		}
		return ALLOW;
	}
	if (name === "busybox") {
		if (args.length === 0) return ALLOW;
		if (args[0].dynamic) return deny("a `busybox` applet the guard cannot read");
		if (args[0].text.startsWith("-")) {
			return deny(`\`busybox ${args[0].text}\`: a busybox option the guard cannot read`);
		}
		return checkNested(state, (nested) =>
			checkSimpleCommand(
				{ words: args, redirects: [], pipedInto: cmd.pipedInto, subshell: cmd.subshell, heredocs: cmd.heredocs },
				nested,
			),
		);
	}
	if (name === "cd" || name === "pushd") {
		// A pipe member or a background job runs in a subshell, so its `cd` does
		// not move this shell: lose the folder instead of guessing.
		if (cmd.subshell) {
			state.cwd = undefined;
			return ALLOW;
		}
		const target = args.find((a) => !a.text.startsWith("-") || a.text === "-");
		if (!target) state.cwd = name === "cd" ? homedir() : undefined;
		else if (target.dynamic || target.text === "-" || /^[+-]\d+$/.test(target.text) || unknownTilde(target)) {
			// `-` and `+N` are directory-stack moves, not paths.
			state.cwd = undefined;
		} else if (state.cwd !== undefined || isAbsolute(expandHomeWord(target))) {
			state.cwd = resolveReal(state.cwd ?? "/", expandHomeWord(target));
		}
		return ALLOW;
	}
	if (name === "popd") {
		state.cwd = undefined;
		return ALLOW;
	}
	if (name === "git") return checkGit(args, state);
	const gitDirWrite = checkGitDirOperands(name, args, state);
	if (!gitDirWrite.ok) return gitDirWrite;
	if (name === "ln") {
		const symlink = checkSymlinkTarget(args, state);
		if (!symlink.ok) return symlink;
	}
	if (name === "rm") return checkRm(args, state);
	if (name === "find") return checkFind(args, state);
	if (name === "xargs") return checkXargs(args, state);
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
		// A background `eval` runs in a subshell: its `cd` must not move this shell.
		// Bash's `eval` takes `--` as the end of its options and drops it.
		const words = args[0]?.text === "--" ? args.slice(1) : args;
		const script = words.map((a) => a.text).join(" ");
		return checkNested(state, (nested) => checkScript(script, nested), { shareCwd: !cmd.subshell });
	}
	if (name === "trap") {
		// `trap 'cmd' EXIT` runs `cmd` later in this shell: check it as a script.
		const body = args[0];
		if (!body || body.text.startsWith("-")) return ALLOW;
		if (body.dynamic) return deny("`trap` of text the guard cannot read");
		return checkNested(state, (nested) => checkScript(body.text, nested), { shareCwd: !cmd.subshell });
	}
	if (name === "alias") {
		// `alias g='git push'` runs its value when `g` is used: check each value as a script.
		for (const arg of args) {
			const eq = arg.text.indexOf("=");
			if (eq < 0) continue;
			if (arg.dynamic) return deny("an `alias` value the guard cannot read");
			const value = arg.text.slice(eq + 1);
			const verdict = checkNested(state, (nested) => checkScript(value, nested), { shareCwd: false });
			if (!verdict.ok) return verdict;
		}
		return ALLOW;
	}
	if (name === "source" || name === ".") {
		if (cmd.pipedInto && args.length === 0) return deny("a pipe into `source`");
		if (args.some((a) => a.procSub)) return deny("`source` of a process substitution");
		const target = args[0];
		if (target && (target.dynamic || stdinSource(target.text, state.cwd))) {
			return deny("`source` of stdin or of a path the guard cannot read");
		}
		return ALLOW;
	}
	if (SHELLS.has(name)) {
		if (args.some((a) => a.procSub)) return deny(`\`${name}\` with a process substitution`);
		const shell = shellScript(args);
		if (shell.kind === "deny") return deny(shell.reason);
		if (shell.kind === "script") {
			if (!shell.script) return deny(`\`${name} -c\` with no script`);
			if (shell.script.dynamic) return deny(`\`${name} -c\` with a script the guard cannot read`);
			const script = shell.script.text;
			return checkNested(state, (nested) => checkScript(script, nested));
		}
		if (shell.kind === "file") {
			if (shell.file.dynamic) return deny(`\`${name}\`: a script path the guard cannot read`);
			if (!stdinSource(shell.file.text, state.cwd)) return ALLOW;
		}
		if (cmd.pipedInto) return deny(`a pipe into \`${name}\` runs text the guard cannot see`);
		return checkStdinScript(cmd, name, state);
	}
	return ALLOW;
}

/**
 * `find` options both guards block. The order matches the read-only allowlist's
 * list, so `-exec` is reported before `-execdir`. `-exec`, `-execdir`, `-ok`
 * and `-okdir` run a command (the rules check it); `-delete`, `-fprint`,
 * `-fprint0`, `-fprintf` and `-fls` write or delete files.
 */
export const FIND_BLOCKED_OPTIONS = [
	"-delete",
	"-exec",
	"-execdir",
	"-ok",
	"-okdir",
	"-fprint",
	"-fprint0",
	"-fprintf",
	"-fls",
] as const;

const FIND_EXEC = new Set<string>(FIND_BLOCKED_OPTIONS.filter((option) => /^-(exec|ok)/.test(option)));
const FIND_DESTRUCTIVE = new Set<string>(FIND_BLOCKED_OPTIONS.filter((option) => !FIND_EXEC.has(option)));

function checkFind(args: Word[], state: ShellState): GuardVerdict {
	let i = 0;
	while (i < args.length) {
		const a = args[i].text;
		if (["-L", "-H", "-P"].includes(a) || /^-O\d*$/.test(a)) {
			i++;
			continue;
		}
		if (a === "-D") {
			i += 2;
			continue;
		}
		if (a === "-files0-from" || a.startsWith("-files0-from=")) {
			return deny("a `find` start path list the guard cannot read");
		}
		break;
	}
	const roots: Word[] = [];
	while (i < args.length) {
		const a = args[i].text;
		if (a.startsWith("-") || a === "(" || a === "!" || a === ")" || a === ",") break;
		if (args[i].dynamic) return deny(`a \`find\` start path the guard cannot read (\`${a}\`)`);
		roots.push(args[i]);
		i++;
	}
	if (roots.length === 0) {
		roots.push({ text: ".", dynamic: false, quoted: false, procSub: false, glob: false, tildeUnquoted: false });
	}
	const rootPaths: string[] = [];
	for (const root of roots) {
		const verdict = checkPathPolicy({
			root: state.root,
			cwd: state.cwd,
			subject: `\`find ${root.text}\``,
			word: root,
			globParent: true,
		});
		if (!verdict.ok) return verdict;
		rootPaths.push(verdict.path);
	}
	const placeholder = rootPaths[0] ?? state.root;
	for (; i < args.length; i++) {
		if (FIND_DESTRUCTIVE.has(args[i].text)) return deny(`\`find ${args[i].text}\` writes or deletes files`);
		if (args[i].text === "-files0-from" || args[i].text.startsWith("-files0-from=")) {
			return deny("a `find` start path list the guard cannot read");
		}
		if (!FIND_EXEC.has(args[i].text)) continue;
		const words: Word[] = [];
		let j = i + 1;
		while (j < args.length && args[j].text !== ";" && args[j].text !== "+") {
			const arg = args[j];
			words.push(arg.text.includes("{}") ? { ...arg, text: arg.text.replaceAll("{}", placeholder) } : arg);
			j++;
		}
		if (words.length > 0) {
			const verdict = checkNested(state, (nested) =>
				checkSimpleCommand({ words, redirects: [], pipedInto: false, subshell: false, heredocs: [] }, nested),
			);
			if (!verdict.ok) return verdict;
		}
		i = j;
	}
	return ALLOW;
}

/** A shell that reads its script from stdin: check the heredoc, here-string or file that feeds it. */
function checkStdinScript(cmd: SimpleCommand, name: string, state: ShellState): GuardVerdict {
	return checkNested(state, (nested) => {
		for (const r of cmd.redirects) {
			if (r.op === "<" && r.target.procSub) return deny(`\`${name}\` that reads a process substitution`);
			if (r.op === "<<<") {
				if (r.target.dynamic) return deny(`\`${name} <<<\` with a script the guard cannot read`);
				const verdict = checkScript(r.target.text, nested);
				if (!verdict.ok) return verdict;
			}
		}
		for (const body of cmd.heredocs) {
			const verdict = checkScript(body, nested);
			if (!verdict.ok) return verdict;
		}
		return ALLOW;
	});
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
		const verdict = checkNested(state, (nested) => checkScript(body, nested));
		if (!verdict.ok) return verdict;
	}
	return walkLists(parsed.commands, state);
}

/** The state of one and-or list while `walkLists` reads it. */
interface ListState {
	/** The folder when the list started: a background list leaves the shell here. */
	start: string | undefined;
	/** A later member moved the folder: after the list, the folder is unknown. */
	uncertain: boolean;
	/** Some member of the list moved the folder. */
	moved: boolean;
	/** The pipelines of the list so far, the current one included. */
	pipelines: number;
	/** Set when the first pipeline is a plain `cd` or `pushd` that moved the folder: the folder before it. */
	firstCd?: { before: string | undefined };
	/** Set while a `||` member after a move runs: what to do when that pipeline ends. */
	orPending?: { exitOnly: boolean; moved: string | undefined };
}

/** A compound command that is open: `if`, a loop, `case` or `{ … }`. */
interface Frame {
	keyword: string;
	/** A command in the compound moved the folder, maybe back to where it was. */
	moved: boolean;
	/** The list that holds the compound, and the folder and operator before it. */
	outer: ListState;
	before: string | undefined;
	op: "&&" | "||" | undefined;
}

const OPENERS = new Set(["if", "while", "until", "for", "select", "case", "{"]);
const CLOSERS = new Set(["fi", "done", "esac", "}"]);

/** A plain `exit` or `exit N`: the shell stops, so nothing after it runs. */
function isPlainExit(cmd: SimpleCommand): boolean {
	const [head, ...rest] = cmd.words;
	return (
		head !== undefined &&
		head.text === "exit" &&
		!head.quoted &&
		!head.dynamic &&
		rest.length <= 1 &&
		cmd.redirects.length === 0 &&
		!cmd.subshell &&
		!cmd.keywords
	);
}

/** A command whose real command is `cd` or `pushd`. */
function isPlainCd(cmd: SimpleCommand): boolean {
	if (cmd.keywords) return false;
	const words = unwrap(cmd.words);
	return typeof words !== "string" && words.length > 0 && ["cd", "pushd"].includes(words[0].text);
}

/**
 * Check the commands in order and follow the folder. A `cd` that may not run
 * makes the folder unknown:
 * - A move after `&&` holds only for the later `&&` members of its list. A move
 *   after `||` makes the folder unknown at once.
 * - A `||` member runs when the member before it failed. After a first-member
 *   `cd`, it runs in the folder from before the `cd`. After other moves, the
 *   folder is unknown. When the `||` member is not a plain `exit`, the folder is
 *   unknown after it.
 * - A move in a compound command (`if`, a loop, `case` or `{ … }`) makes the
 *   folder unknown at its `else`, `elif`, `until` body and closing word. Inside
 *   one branch, a move holds for the commands after it.
 * - A list in the background (`&`) runs in a subshell: the shell stays in the
 *   folder where the list started.
 */
function walkLists(commands: SimpleCommand[], state: ShellState): GuardVerdict {
	const newList = (): ListState => ({ start: state.cwd, uncertain: false, moved: false, pipelines: 1 });
	let list = newList();
	const frames: Frame[] = [];
	/** End the current `||` pipeline: back to the folder of the `cd` after an `exit`, else unknown. */
	const endOr = () => {
		if (!list.orPending) return;
		state.cwd = list.orPending.exitOnly ? list.orPending.moved : undefined;
		list.orPending = undefined;
	};
	const endList = () => {
		endOr();
		if (list.uncertain) state.cwd = undefined;
	};
	/** Record a move in the current list, the way an `op` member moves it. */
	const recordMove = (op: "&&" | "||" | undefined) => {
		for (const frame of frames) frame.moved = true;
		list.moved = true;
		if (op === "||") state.cwd = undefined;
		else if (op === "&&") list.uncertain = true;
	};

	for (const cmd of commands) {
		const keywords = cmd.keywords ?? [];
		// The operator belongs to the list where the command starts.
		if (!cmd.pipedInto) {
			if (cmd.op === undefined) {
				endList();
				list = newList();
			} else {
				endOr();
				list.pipelines++;
				if (cmd.op === "||") {
					if (list.uncertain) {
						state.cwd = undefined;
						list.uncertain = false;
					}
					if (list.moved) {
						const moved = state.cwd;
						state.cwd = list.firstCd && list.pipelines === 2 ? list.firstCd.before : undefined;
						list.orPending = { exitOnly: isPlainExit(cmd), moved };
					}
				}
			}
		} else if (list.orPending) {
			list.orPending.exitOnly = false;
		}
		let op = cmd.op;
		let closed: Frame | undefined;
		for (const word of keywords) {
			if (OPENERS.has(word)) {
				frames.push({ keyword: word, moved: false, outer: list, before: state.cwd, op });
				list = newList();
				op = undefined;
			} else if (CLOSERS.has(word)) {
				endList();
				const frame = frames.pop();
				if (!frame || frame.moved) state.cwd = undefined;
				if (frame) {
					list = frame.outer;
					closed = frame;
				}
				op = undefined;
			} else if (word !== "!") {
				// `then`, `do`, `elif`, `else`: a new list in the same compound.
				endList();
				const frame = frames[frames.length - 1];
				const otherBranch = word === "else" || word === "elif" || (word === "do" && frame?.keyword === "until");
				if (!frame || (otherBranch && frame.moved)) state.cwd = undefined;
				list = newList();
				op = undefined;
			}
		}
		if (closed && state.cwd !== closed.before) recordMove(closed.op);
		const before = state.cwd;
		const verdict = checkSimpleCommand(cmd, state);
		if (!verdict.ok) return verdict;
		if (state.cwd !== before) {
			recordMove(op);
			// `! cd x && …`: the `&&` member runs when the `cd` failed.
			if (keywords.includes("!")) state.cwd = undefined;
			if (op === undefined && list.pipelines === 1 && !cmd.pipedInto && isPlainCd(cmd)) {
				list.firstCd = { before };
			}
		}
		if (cmd.background) {
			// The list ran in a subshell. An unknown folder stays unknown.
			if (state.cwd !== undefined) state.cwd = list.start;
			list = newList();
		}
	}
	// A foreground `eval` shares this folder with the outer shell.
	endList();
	return ALLOW;
}

/**
 * Decide whether a session may run a `bash` command. `root` is the project
 * root, `cwd` the folder the command starts in; both realpath.
 */
function checkCommand(command: string, root: string, cwd: string, push: PushPolicy | undefined): GuardVerdict {
	if (command.trim() === "") return ALLOW;
	return checkScript(command, { root, cwd, depth: 0, push });
}

/** Decide whether a session may `edit` or `write` a path. */
function checkPath(path: string, root: string, cwd: string): GuardVerdict {
	if (typeof path !== "string" || path.trim() === "") return deny("an empty path");
	let text = path.replace(/^@/, "");
	// Pi turns a `file://` URL into the path it names before it writes, so check that path.
	if (/^file:/i.test(text)) {
		try {
			text = fileURLToPath(text);
		} catch {
			return deny(`\`${path}\`: a file URL the guard cannot read`);
		}
	}
	const word: Word = {
		text,
		dynamic: false,
		quoted: false,
		procSub: false,
		glob: false,
		tildeUnquoted: true,
	};
	const verdict = checkPathPolicy({ root, cwd, subject: `\`${path}\``, word });
	return verdict.ok ? ALLOW : verdict;
}

type ToolCallInput = { readonly command?: unknown; readonly path?: unknown };

/**
 * Decide whether a tool call may run. Resolves the project root from `cwd` and
 * checks a `bash` command or an `edit` / `write` path. Any other tool name is
 * allowed. A guarded tool whose argument is missing or not a string is denied.
 */
/** Options a consumer passes to `checkToolCall`. */
export interface GuardOptions {
	/**
	 * Allow `git push <remote> <branch>…` when every destination is a branch other than
	 * a protected one (`main`, `master`). Off by default: any `git push` is blocked.
	 */
	readonly allowBranchPush?: boolean;
	/**
	 * Branch patterns a push may not reach, used with `allowBranchPush`. `*` matches any
	 * run of characters, `/` included; the match ignores case. The default is
	 * `DEFAULT_PROTECTED_BRANCHES`. The remote's default branch (`refs/remotes/<remote>/HEAD`)
	 * is protected as well, whatever this list holds.
	 */
	readonly protectedBranches?: readonly string[];
}

export function checkToolCall(
	toolName: string,
	input: ToolCallInput,
	cwd: string,
	options: GuardOptions = {},
): GuardVerdict {
	if (toolName !== "bash" && toolName !== "edit" && toolName !== "write") return ALLOW;
	const start = resolveReal(cwd, ".");
	const root = findProjectRoot(start);
	if (toolName === "bash") {
		const command = input.command;
		if (typeof command !== "string") return deny("the guard cannot read the command");
		const push =
			options.allowBranchPush === true
				? { protectedBranches: (options.protectedBranches ?? DEFAULT_PROTECTED_BRANCHES).map(branchPattern) }
				: undefined;
		return checkCommand(command, root, start, push);
	}
	const path = input.path;
	if (typeof path !== "string") return deny("an empty path");
	return checkPath(path, root, start);
}
