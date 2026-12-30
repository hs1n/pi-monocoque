/**
 * secret-paths — the secret-path deny list of the read-only profiles (scout, reviewer).
 *
 * A web page that a scout fetches can tell it to read a secret and then put the
 * secret into a `web_fetch` URL. These children have `web_fetch`, so the read is
 * the step to stop. The read-only guard (bash-guard.ts) calls this module for
 * each `bash` path argument and for the `path` (and the `grep` `glob`) of the Pi
 * `read`, `grep`, `find` and `ls` tools.
 *
 * This is a DENY LIST, not a boundary. It knows only the paths in
 * `SECRET_PATH_RULES`. A recursive `grep -r` or `rg` over a parent folder (the
 * home folder, or a project with a `.env`) still reads the files below it, and a
 * secret at a path that is not on the list is not protected.
 */

import { type Dirent, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { GuardVerdict } from "@hs1n/mono-guard-rules";

/**
 * The well-known secret paths. Each one holds a credential that a model could
 * put into a URL: SSH and GPG keys, cloud and registry credentials, GitHub and
 * Pi tokens, and project `.env` files.
 *
 * - `homeEntries`: paths below the home folder. The entry and everything below it are secret.
 * - `namePatterns`: file names that are secret in any folder. They match the last path component.
 * - `allowedNames`: names that a name pattern matches but that hold only examples.
 * - `absolutePatterns`: absolute paths that are secret: `/proc/<pid>/environ` (and
 *   `/proc/self/…`, `/proc/<pid>/task/<tid>/…`) holds the environment of a process,
 *   with its API keys.
 *
 * All matches ignore case, because the default macOS file system does.
 */
export const SECRET_PATH_RULES = {
	homeEntries: [
		".ssh",
		".aws",
		".gnupg",
		".config/gh",
		".netrc",
		".pi/agent/auth.json",
		".docker/config.json",
		".kube/config",
	],
	namePatterns: [/^\.env$/i, /^\.env\./i, /\.pem$/i, /\.key$/i, /^id_rsa/i, /^id_ed25519/i],
	allowedNames: [".env.example", ".env.sample"],
	absolutePatterns: [/^\/proc\/.+\/environ$/i],
} as const;

const ALLOW: GuardVerdict = { ok: true };

/** Most matches one glob may expand to before the guard stops and denies. */
const GLOB_LIMIT = 2000;
/** Most words one brace expression may expand to before the guard stops and denies. */
const BRACE_LIMIT = 64;

function realpathOrUndefined(path: string): string | undefined {
	try {
		return realpathSync.native(path);
	} catch {
		return undefined;
	}
}

/** The home folder and its real path. */
function homes(): string[] {
	const home = homedir();
	const real = realpathOrUndefined(home);
	return [...new Set([home, real].filter((h): h is string => !!h))];
}

/** Each secret root as an absolute path, lower case: lexical, and real when it exists. */
function secretRoots(): string[] {
	const roots = new Set<string>();
	for (const home of homes()) {
		for (const entry of SECRET_PATH_RULES.homeEntries) {
			const root = join(home, entry);
			roots.add(root.toLowerCase());
			const real = realpathOrUndefined(root);
			if (real) roots.add(real.toLowerCase());
		}
	}
	return [...roots];
}

function isSecretName(name: string): boolean {
	const lower = name.toLowerCase();
	if ((SECRET_PATH_RULES.allowedNames as readonly string[]).includes(lower)) return false;
	return SECRET_PATH_RULES.namePatterns.some((re) => re.test(name));
}

/** True when an absolute, normalized path is on the deny list. */
export function isSecretPath(absolute: string): boolean {
	const lower = absolute.toLowerCase();
	if (secretRoots().some((root) => lower === root || lower.startsWith(root + sep))) return true;
	if (SECRET_PATH_RULES.absolutePatterns.some((re) => re.test(absolute))) return true;
	return isSecretName(basename(absolute));
}

/**
 * The real path of `raw` (absolute, not normalized), following symlinks in
 * order, so `link/../x` follows `link` before `..`. When the full path does not
 * exist, the longest existing prefix is resolved and the rest is appended.
 */
function realCandidate(raw: string): string | undefined {
	const tail: string[] = [];
	let head = raw;
	for (;;) {
		const real = realpathOrUndefined(head);
		if (real !== undefined) return tail.length ? resolve(real, ...tail.reverse()) : real;
		const parent = dirname(head);
		if (parent === head) return undefined;
		tail.push(basename(head));
		head = parent;
	}
}

/** The lexical and the real form of an absolute path, as the checks see them. */
function candidates(unnormalized: string): string[] {
	const out = [resolve(unnormalized)];
	const real = realCandidate(unnormalized);
	if (real && real !== out[0]) out.push(real);
	return out;
}

/** A display form of a path for the deny reason: `~/…` below the home folder. */
function shown(absolute: string): string {
	const home = homedir();
	return absolute === home || absolute.startsWith(home + sep) ? `~${absolute.slice(home.length)}` : absolute;
}

/** The deny reason that names the path. */
export function secretDenyReason(path: string): string {
	return `\`${path}\` is a known secret path (keys, tokens, credentials, a .env file or a process environment), so a read-only child may not read or list it. Do not try another way to read it; say in your report that the task needs this file`;
}

function deny(absolute: string): GuardVerdict {
	return { ok: false, reason: secretDenyReason(shown(absolute)) };
}

/** Check an absolute, not normalized path: lexical and real forms. */
function checkAbsolute(unnormalized: string): GuardVerdict {
	for (const candidate of candidates(unnormalized)) {
		if (isSecretPath(candidate)) return deny(candidate);
	}
	return ALLOW;
}

/**
 * Resolve a path the way Pi's file tools do (`@` prefix, `~`, `~/…`,
 * `file://`, Unicode spaces) and check it. The child `cwd` is the base of a
 * relative path.
 */
export function checkSecretPath(raw: string, cwd: string): GuardVerdict {
	let path = raw.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, " ");
	if (path.startsWith("@")) path = path.slice(1);
	if (path === "~") path = homedir();
	else if (path.startsWith("~/")) path = join(homedir(), path.slice(2));
	else if (path.startsWith("file://")) {
		try {
			path = fileURLToPath(path);
		} catch {
			// Not a file URL Pi can read either: check it as a plain path.
		}
	}
	return checkAbsolute(isAbsolute(path) ? path : `${cwd}/${path}`);
}

// ---------------------------------------------------------------------------
// Shell words: `~` expansion, braces and globs, as bash expands them.
// ---------------------------------------------------------------------------

/** The first `{…,…}` group at or after `from`: its open and close index and the comma indexes. */
function braceGroup(w: string, from: number): { open: number; close: number; commas: number[] } | undefined {
	for (let open = w.indexOf("{", from); open >= 0; open = w.indexOf("{", open + 1)) {
		let depth = 0;
		const commas: number[] = [];
		for (let i = open; i < w.length; i++) {
			if (w[i] === "{") depth++;
			else if (w[i] === "}" && --depth === 0) {
				if (commas.length > 0) return { open, close: i, commas };
				break;
			} else if (w[i] === "," && depth === 1) commas.push(i);
		}
	}
	return undefined;
}

/** Expand `{a,b}` lists; a `{x..y}` sequence becomes `*`. Undefined when the word expands to too many words. */
function expandBraces(word: string): string[] | undefined {
	const out: string[] = [];
	const walk = (w: string): boolean => {
		const group = braceGroup(w, 0);
		if (!group) {
			out.push(w);
			return out.length <= BRACE_LIMIT;
		}
		let start = group.open + 1;
		for (const end of [...group.commas, group.close]) {
			if (!walk(w.slice(0, group.open) + w.slice(start, end) + w.slice(group.close + 1))) return false;
			start = end + 1;
		}
		return true;
	};
	return walk(word.replace(/\{[^{},]*\.\.[^{},]*\}/g, "*")) ? out : undefined;
}

const GLOB_CHARS = /[*?[]/;

/** A bash glob component as a regex. A leading `.` must match literally, as bash does without dotglob. */
function globRegex(component: string): RegExp {
	let re = "";
	for (let i = 0; i < component.length; i++) {
		const c = component[i];
		if (c === "*") re += ".*";
		else if (c === "?") re += ".";
		else if (c === "[") {
			const end = component.indexOf("]", i + 2);
			if (end < 0) re += "\\[";
			else {
				let body = component.slice(i + 1, end);
				if (body.startsWith("!")) body = `^${body.slice(1)}`;
				re += `[${body.replace(/\\/g, "\\\\")}]`;
				i = end;
			}
		} else re += c.replace(/[.+^${}()|\\]/g, "\\$&");
	}
	return new RegExp(`^${re}$`);
}

/** Expand a glob against the file system. Undefined when it has too many matches. */
function expandGlob(absolute: string): string[] | undefined {
	const parts = absolute.split("/").filter((p, i) => p !== "" || i === 0);
	let current = [parts[0] === "" ? "/" : parts[0]];
	for (const part of parts.slice(1)) {
		if (!GLOB_CHARS.test(part)) {
			current = current.map((dir) => join(dir, part));
			continue;
		}
		const re = globRegex(part);
		const next: string[] = [];
		for (const dir of current) {
			let entries: Dirent[];
			try {
				entries = readdirSync(dir, { withFileTypes: true });
			} catch {
				continue;
			}
			for (const entry of entries) {
				if (entry.name.startsWith(".") && !part.startsWith(".")) continue;
				if (re.test(entry.name)) next.push(join(dir, entry.name));
				if (next.length > GLOB_LIMIT) return undefined;
			}
		}
		current = next;
	}
	return current;
}

/**
 * Check one shell word as a path that bash may read, from each possible
 * working folder. Bash expands `~`, braces and globs, so this does too.
 */
export function checkSecretWord(word: string, cwds: readonly string[]): GuardVerdict {
	if (word === "") return ALLOW;
	if (/^~[^/]/.test(word)) {
		return { ok: false, reason: `\`${word}\` names another user's home folder, which the guard cannot check` };
	}
	const words = word.includes("{") ? expandBraces(word) : [word];
	if (!words) return { ok: false, reason: `\`${word}\` expands to too many paths to check for secrets` };
	for (const w of words) {
		const expanded = w === "~" ? homedir() : w.startsWith("~/") ? join(homedir(), w.slice(2)) : w;
		for (const cwd of cwds) {
			const absolute = isAbsolute(expanded) ? expanded : `${cwd}/${expanded}`;
			const verdict = checkAbsolute(absolute);
			if (!verdict.ok) return verdict;
			if (!GLOB_CHARS.test(expanded)) continue;
			const matches = expandGlob(resolve(absolute));
			if (!matches) return { ok: false, reason: `\`${word}\` matches too many paths to check for secrets` };
			for (const match of matches) {
				const hit = checkAbsolute(match);
				if (!hit.ok) return hit;
			}
		}
	}
	return ALLOW;
}

/** The secret-name test of a glob filter (`grep` `glob`, `rg -g`): its last component, or a secret home entry it names. */
export function checkGlobFilter(glob: string): GuardVerdict {
	if (glob.startsWith("!")) return ALLOW;
	const alternatives = expandBraces(glob.toLowerCase());
	if (!alternatives)
		return { ok: false, reason: `glob \`${glob}\` expands to too many patterns to check for secrets` };
	const samples = [".env", ".env.local", "id_rsa", "id_ed25519", "server.pem", "server.key"];
	for (const lower of alternatives) {
		const components = lower.split("/");
		const last = components[components.length - 1] ?? "";
		// `prod*.pem` → `prodx.pem`; `id_*` matches the sample `id_rsa`.
		const filled = last.replace(/\[[^\]]*\]/g, "x").replace(/[*?]/g, "x");
		const lastHits =
			isSecretName(filled) ||
			(GLOB_CHARS.test(last) &&
				!/^\**$/.test(last) &&
				samples.some((n) => isSecretName(n) && globRegex(last).test(n)));
		const namesEntry = SECRET_PATH_RULES.homeEntries.some((entry) =>
			entry.includes("/") ? lower.includes(entry) : components.includes(entry),
		);
		if (lastHits || namesEntry) return { ok: false, reason: secretDenyReason(`glob ${glob}`) };
	}
	return ALLOW;
}

/**
 * Check the path inputs of a Pi `read`, `grep`, `find` or `ls` call. Undefined
 * for another tool. `find`'s `pattern` is not checked: it returns names only.
 */
export function checkSecretToolInput(
	toolName: string,
	input: Record<string, unknown>,
	cwd: string,
): GuardVerdict | undefined {
	if (toolName !== "read" && toolName !== "grep" && toolName !== "find" && toolName !== "ls") return undefined;
	const path = typeof input.path === "string" && input.path !== "" ? input.path : toolName === "read" ? "" : ".";
	const verdict = checkSecretPath(path, cwd);
	if (!verdict.ok) return verdict;
	if (toolName === "grep" && typeof input.glob === "string") return checkGlobFilter(input.glob);
	return ALLOW;
}
