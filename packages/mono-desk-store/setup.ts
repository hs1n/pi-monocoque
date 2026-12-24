/**
 * `desk setup`: link the `desk` CLI into `~/.local/bin` and add a managed block
 * to the tmux config, so the desk shows in the status line and opens in a popup.
 *
 * It is split into `planSetup` (reads only, says what would change) and
 * `applySetup` (writes), so a caller shows the plan and asks before it touches
 * the user's dotfiles. The tmux block sits between two marker lines and is
 * replaced in place on a rerun; `planRemove` / `applyRemove` take it out again.
 *
 * The block never overrides what the user set themselves: when their config
 * already sets `status-right` or `status-interval`, or binds one of the keys,
 * that line is left out of the block and the plan says what to add by hand.
 */

import { execFileSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	statSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const BLOCK_BEGIN = "# >>> mono-desk (managed by `desk setup`; remove with `desk setup --remove`) >>>";
export const BLOCK_END = "# <<< mono-desk <<<";
export const DEFAULT_TRIAGE_KEY = "D";
export const DEFAULT_LIST_KEY = "W";
export const DEFAULT_JUMP_KEY = "S";
export const DEFAULT_OPEN_KEY = "N";
export const DEFAULT_BRIEF_KEY = "B";
/**
 * Pane borders show each pane's title; Pi sessions title themselves
 * `pi:<role> · <status>`: one waiting on the user (`!` in the title) is drawn bold
 * yellow, a working one green, the rest in the default border colors.
 */
export const PANE_BORDER_FORMAT =
	"#{?#{m:*! *,#{pane_title}},#[fg=yellow#,bold],#{?#{m:*· working*,#{pane_title}},#[fg=green],}}" +
	"#{pane_index} #{pane_title}#[default]";

/** A tmux key name we accept: a letter, digit, or a modifier form such as `M-d` / `C-d`. */
const KEY_NAME = /^(?:[CMS]-)*[A-Za-z0-9]$/;

export type LinkState = "missing" | "ours" | "other";
export type BlockState = "missing" | "same" | "different";

export interface SetupOptions {
	env?: NodeJS.ProcessEnv;
	home?: string;
	/** The CLI entry to link; default: this package's `bin/desk.mjs`. */
	binPath?: string;
	triageKey?: string;
	listKey?: string;
	jumpKey?: string;
	openKey?: string;
	briefKey?: string;
}

export interface SetupPlan {
	/** The real path of `bin/desk.mjs`. */
	binTarget: string;
	/** Where the `desk` link goes: `~/.local/bin/desk`. */
	linkPath: string;
	linkState: LinkState;
	/** The tmux config to edit, and whether it exists yet. */
	tmuxConf: string;
	tmuxConfExists: boolean;
	/** The managed block to write, with its marker lines. */
	block: string;
	blockState: BlockState;
	/** Lines the user should add to their own config, because the block leaves them out. */
	manual: string[];
	/** Problems that do not stop setup but the user should know. */
	warnings: string[];
}

function defaultBinPath(): string {
	return fileURLToPath(new URL("./bin/desk.mjs", import.meta.url));
}

function readText(path: string): string {
	return existsSync(path) ? readFileSync(path, "utf8") : "";
}

/**
 * tmux reads `~/.tmux.conf`, else `$XDG_CONFIG_HOME/tmux/tmux.conf`, else
 * `~/.config/tmux/tmux.conf`. Edit the first that exists; create `~/.tmux.conf` when none does.
 */
export function tmuxConfPath(home: string, env: NodeJS.ProcessEnv): string {
	const xdg = env.XDG_CONFIG_HOME?.trim();
	const candidates = [
		join(home, ".tmux.conf"),
		...(xdg && isAbsolute(xdg) ? [join(xdg, "tmux", "tmux.conf")] : []),
		join(home, ".config", "tmux", "tmux.conf"),
	];
	return candidates.find((p) => existsSync(p)) ?? candidates[0];
}

/** The config text with the managed block (if any) cut out, and the block itself. */
export function splitBlock(text: string): { outside: string; block?: string } {
	const begin = text.indexOf(BLOCK_BEGIN);
	if (begin === -1) return { outside: text };
	const endMarker = text.indexOf(BLOCK_END, begin);
	if (endMarker === -1) return { outside: text };
	const end = endMarker + BLOCK_END.length;
	const after = text[end] === "\n" ? end + 1 : end;
	return { outside: text.slice(0, begin) + text.slice(after), block: text.slice(begin, end) };
}

/** Non-comment lines of `text`. */
function settingLines(text: string): string[] {
	return text
		.split("\n")
		.map((l) => l.trim())
		.filter((l) => l !== "" && !l.startsWith("#"));
}

function setsOption(lines: readonly string[], option: string): boolean {
	return lines.some((l) => new RegExp(`^set(-option)?\\b.*\\s${option}(\\s|$)`).test(l));
}

/** True when a line binds `key` in the prefix table (plain `bind K`, or `-T prefix`). */
function bindsKey(lines: readonly string[], key: string): boolean {
	return lines.some((l) => {
		const words = l.split(/\s+/);
		if (words[0] !== "bind" && words[0] !== "bind-key") return false;
		let table = "prefix";
		let i = 1;
		for (; i < words.length && words[i].startsWith("-"); i++) {
			if (words[i] === "-n") table = "root";
			else if (words[i] === "-T") table = words[++i] ?? "";
		}
		return table === "prefix" && words[i] === key;
	});
}

/** Single-quote `value` for tmux's config parser. */
function quote(value: string): string {
	return `'${value.replace(/'/g, "'\\''")}'`;
}

function onPath(dir: string, env: NodeJS.ProcessEnv): boolean {
	return (env.PATH ?? "").split(delimiter).some((p) => p && resolve(p) === resolve(dir));
}

function linkStateOf(linkPath: string, target: string): LinkState {
	let stat: ReturnType<typeof lstatSync>;
	try {
		stat = lstatSync(linkPath);
	} catch {
		return "missing";
	}
	if (!stat.isSymbolicLink()) return "other";
	const current = resolve(dirname(linkPath), readlinkSync(linkPath));
	return current === target ? "ours" : "other";
}

/** Work out what setup would change. Reads only. Throws on a bad key name. */
export function planSetup(options: SetupOptions = {}): SetupPlan {
	const env = options.env ?? process.env;
	const home = options.home ?? homedir();
	const triageKey = options.triageKey ?? DEFAULT_TRIAGE_KEY;
	const listKey = options.listKey ?? DEFAULT_LIST_KEY;
	const jumpKey = options.jumpKey ?? DEFAULT_JUMP_KEY;
	const openKey = options.openKey ?? DEFAULT_OPEN_KEY;
	const briefKey = options.briefKey ?? DEFAULT_BRIEF_KEY;
	const keys = [triageKey, listKey, jumpKey, openKey, briefKey];
	for (const key of keys) {
		if (!KEY_NAME.test(key)) throw new Error(`not a tmux key name: ${JSON.stringify(key)} (e.g. D, M-d)`);
	}
	if (new Set(keys).size !== keys.length) throw new Error("the triage, list, jump, open and brief keys must differ");

	const binTarget = realpathSync(options.binPath ?? defaultBinPath());
	const linkPath = join(home, ".local", "bin", "desk");
	const tmuxConf = tmuxConfPath(home, env);
	const current = readText(tmuxConf);
	const { outside, block: existing } = splitBlock(current);
	const lines = settingLines(outside);
	// The path goes inside a tmux string and then a shell command; allow only plain characters.
	if (!/^[A-Za-z0-9_./-]+$/.test(linkPath)) {
		throw new Error(`the home path has characters desk setup does not write into tmux config: ${linkPath}`);
	}

	const body: string[] = [];
	const manual: string[] = [];
	if (!setsOption(lines, "status-interval")) body.push("set -g status-interval 5");
	// --notify: the status line, run every few seconds, also announces new and overdue decisions.
	const status = `#(${linkPath} status --tmux --notify --triage-key ${triageKey})`;
	if (setsOption(lines, "status-right")) {
		manual.push(`Your tmux config sets status-right; add  ${status}  to it.`);
	} else {
		body.push(`set -g status-right ${quote(`${status} %H:%M %d-%b-%y`)}`);
		body.push("set -g status-right-length 80");
	}
	if (!setsOption(lines, "pane-border-status")) body.push("set -g pane-border-status top");
	if (setsOption(lines, "pane-border-format")) {
		manual.push("Your tmux config sets pane-border-format; include #{pane_title} to see each session's role.");
	} else {
		body.push(`set -g pane-border-format ${quote(PANE_BORDER_FORMAT)}`);
	}
	const binds: Array<[string, string, string]> = [
		[triageKey, `-w 72% -h 60% ${quote(`${linkPath} triage`)}`, "triage"],
		[listKey, `-w 85% -h 80% ${quote(`${linkPath} list --watch`)}`, "list"],
		[jumpKey, `-w 60% -h 40% ${quote(`${linkPath} jump`)}`, "jump"],
		// -d: the popup, and so the default directory, starts where the current pane is.
		[openKey, `-d '#{pane_current_path}' -w 60% -h 30% ${quote(`${linkPath} open`)}`, "open"],
		[briefKey, `-w 80% -h 80% ${quote(`${linkPath} brief --pause`)}`, "brief"],
	];
	for (const [key, popup, what] of binds) {
		if (bindsKey(lines, key)) {
			manual.push(`Your tmux config already binds prefix + ${key}; pick another key for ${what} (--${what}-key).`);
		} else {
			body.push(`bind ${key} display-popup -E ${popup}`);
		}
	}
	const block = [BLOCK_BEGIN, ...body, BLOCK_END].join("\n");

	const warnings: string[] = [];
	if (/[\\/]node_modules[\\/]/.test(binTarget)) {
		warnings.push(
			`desk.mjs is under node_modules (${binTarget}); Node will not run TypeScript from there. Install from a checkout (INSTALL-FORK.md).`,
		);
	}
	if (!onPath(dirname(linkPath), env)) {
		warnings.push(
			`${dirname(linkPath)} is not on your PATH; tmux uses the full path, but add it to run \`desk\` yourself.`,
		);
	}
	const linkState = linkStateOf(linkPath, binTarget);
	if (linkState === "other") warnings.push(`${linkPath} exists and is not this desk; setup leaves it alone.`);

	return {
		binTarget,
		linkPath,
		linkState,
		tmuxConf,
		tmuxConfExists: existsSync(tmuxConf),
		block,
		blockState: existing === undefined ? "missing" : existing === block ? "same" : "different",
		manual,
		warnings,
	};
}

/** True when applying `plan` would change nothing. */
export function isUpToDate(plan: SetupPlan): boolean {
	return plan.linkState !== "missing" && plan.blockState === "same";
}

/** What `applySetup(plan)` would do, one line each, for a confirm prompt. */
export function describeSetup(plan: SetupPlan): string[] {
	const lines: string[] = [];
	if (plan.linkState === "missing") lines.push(`Link ${plan.linkPath} → ${plan.binTarget}`);
	if (plan.blockState === "missing") {
		lines.push(
			`${plan.tmuxConfExists ? "Append to" : "Create"} ${plan.tmuxConf} (a backup goes to .bak):`,
			plan.block,
		);
	} else if (plan.blockState === "different") {
		lines.push(`Replace the mono-desk block in ${plan.tmuxConf} (a backup goes to .bak):`, plan.block);
	}
	if (lines.length === 0) lines.push("Nothing to change: desk is already set up.");
	return [...lines, ...plan.manual, ...plan.warnings];
}

function backup(path: string): void {
	if (existsSync(path)) copyFileSync(path, `${path}.bak`);
}

/** Write a file, keeping the mode of the one it replaces. */
function writeKeepingMode(path: string, text: string): void {
	const mode = existsSync(path) ? statSync(path).mode & 0o777 : 0o644;
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text, { mode });
}

/** Apply `plan`. Returns what was done, one line each. */
export function applySetup(plan: SetupPlan): string[] {
	const done: string[] = [];
	if (plan.linkState === "missing") {
		mkdirSync(dirname(plan.linkPath), { recursive: true });
		symlinkSync(plan.binTarget, plan.linkPath);
		done.push(`Linked ${plan.linkPath}`);
	}
	// A checkout or an archive can drop the exec bit; the link is useless without it.
	const mode = statSync(plan.binTarget).mode;
	if ((mode & 0o111) === 0) chmodSync(plan.binTarget, mode | 0o755);

	if (plan.blockState !== "same") {
		const current = readText(plan.tmuxConf);
		const { outside } = splitBlock(current);
		const base = outside.length === 0 || outside.endsWith("\n") ? outside : `${outside}\n`;
		backup(plan.tmuxConf);
		writeKeepingMode(plan.tmuxConf, `${base}${base ? "\n" : ""}${plan.block}\n`);
		done.push(`${plan.blockState === "missing" ? "Added" : "Updated"} the mono-desk block in ${plan.tmuxConf}`);
	}
	return done;
}

export interface RemovePlan {
	linkPath: string;
	/** Remove the link only when it points at this desk. */
	removeLink: boolean;
	tmuxConf: string;
	removeBlock: boolean;
}

export function planRemove(options: SetupOptions = {}): RemovePlan {
	const env = options.env ?? process.env;
	const home = options.home ?? homedir();
	const binTarget = realpathSync(options.binPath ?? defaultBinPath());
	const linkPath = join(home, ".local", "bin", "desk");
	const tmuxConf = tmuxConfPath(home, env);
	return {
		linkPath,
		removeLink: linkStateOf(linkPath, binTarget) === "ours",
		tmuxConf,
		removeBlock: splitBlock(readText(tmuxConf)).block !== undefined,
	};
}

export function describeRemove(plan: RemovePlan): string[] {
	const lines: string[] = [];
	if (plan.removeLink) lines.push(`Remove the link ${plan.linkPath}`);
	if (plan.removeBlock) lines.push(`Remove the mono-desk block from ${plan.tmuxConf} (a backup goes to .bak)`);
	if (lines.length === 0) lines.push("Nothing to remove.");
	return lines;
}

/** Apply `plan`. The desk data itself is never touched. Returns what was done. */
export function applyRemove(plan: RemovePlan): string[] {
	const done: string[] = [];
	if (plan.removeLink) {
		unlinkSync(plan.linkPath);
		done.push(`Removed ${plan.linkPath}`);
	}
	if (plan.removeBlock) {
		const { outside } = splitBlock(readText(plan.tmuxConf));
		backup(plan.tmuxConf);
		const rest = outside.replace(/\s+$/, "");
		writeKeepingMode(plan.tmuxConf, rest ? `${rest}\n` : "");
		done.push(`Removed the mono-desk block from ${plan.tmuxConf}`);
	}
	return done;
}

/**
 * Reload the tmux config when running inside tmux. Returns a line for the
 * user: what happened, or the command to run.
 */
export function reloadTmux(tmuxConf: string, env: NodeJS.ProcessEnv = process.env): string {
	if (!env.TMUX) return `Run  tmux source-file ${tmuxConf}  (or restart tmux) to load it.`;
	try {
		execFileSync("tmux", ["source-file", tmuxConf], { stdio: "ignore", timeout: 5000 });
		return "Reloaded tmux.";
	} catch {
		return `Could not reload tmux; run  tmux source-file ${tmuxConf}`;
	}
}
