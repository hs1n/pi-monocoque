import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	applyRemove,
	applySetup,
	BLOCK_BEGIN,
	BLOCK_END,
	describeSetup,
	isUpToDate,
	PANE_BORDER_FORMAT,
	planRemove,
	planSetup,
	reloadTmux,
	splitBlock,
	tmuxConfPath,
} from "./setup.js";

let home: string;
let bin: string;
const env = (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({ PATH: "/usr/bin", ...extra });

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "desk-setup-"));
	bin = join(home, "repo", "bin", "desk.mjs");
	mkdirSync(join(home, "repo", "bin"), { recursive: true });
	writeFileSync(bin, "#!/usr/bin/env node\n", { mode: 0o644 });
});

afterEach(() => {
	rmSync(home, { recursive: true, force: true });
});

const plan = (extra: Parameters<typeof planSetup>[0] = {}) => planSetup({ env: env(), home, binPath: bin, ...extra });
const conf = () => join(home, ".tmux.conf");

describe("tmuxConfPath", () => {
	it("prefers ~/.tmux.conf, then the XDG configs, and creates ~/.tmux.conf when none exists", () => {
		expect(tmuxConfPath(home, {})).toBe(conf());
		const xdg = join(home, "xdg", "tmux", "tmux.conf");
		mkdirSync(join(home, "xdg", "tmux"), { recursive: true });
		writeFileSync(xdg, "");
		expect(tmuxConfPath(home, { XDG_CONFIG_HOME: join(home, "xdg") })).toBe(xdg);
		writeFileSync(conf(), "");
		expect(tmuxConfPath(home, { XDG_CONFIG_HOME: join(home, "xdg") })).toBe(conf());
	});
});

describe("setup", () => {
	it("links the CLI, makes it executable, and creates the tmux config with the block", () => {
		const p = plan();
		expect(p).toMatchObject({ linkState: "missing", blockState: "missing", tmuxConfExists: false, manual: [] });
		expect(describeSetup(p)[0]).toBe(`Link ${join(home, ".local/bin/desk")} → ${bin}`);
		applySetup(p);
		expect(statSync(bin).mode & 0o111).not.toBe(0);
		const text = readFileSync(conf(), "utf8");
		const link = join(home, ".local", "bin", "desk");
		expect(text).toBe(
			[
				BLOCK_BEGIN,
				"set -g status-interval 5",
				`set -g status-right '#(${link} status --tmux --notify --triage-key D) %H:%M %d-%b-%y'`,
				"set -g status-right-length 80",
				"set -g pane-border-status top",
				`set -g pane-border-format '${PANE_BORDER_FORMAT}'`,
				`bind D display-popup -E -w 72% -h 60% '${link} triage'`,
				`bind W display-popup -E -w 85% -h 80% '${link} list --watch'`,
				`bind S display-popup -E -w 60% -h 40% '${link} jump'`,
				`bind N display-popup -E -d '#{pane_current_path}' -w 60% -h 30% '${link} open'`,
				`bind B display-popup -E -w 80% -h 80% '${link} brief --pause'`,
				BLOCK_END,
				"",
			].join("\n"),
		);
		expect(isUpToDate(plan())).toBe(true);
		expect(describeSetup(plan())[0]).toBe("Nothing to change: desk is already set up.");
	});

	it("appends after the user's config, keeps its mode, and writes a backup", () => {
		writeFileSync(conf(), "set -g mouse on", { mode: 0o600 });
		applySetup(plan());
		const text = readFileSync(conf(), "utf8");
		expect(text.startsWith(`set -g mouse on\n\n${BLOCK_BEGIN}\n`)).toBe(true);
		expect(statSync(conf()).mode & 0o777).toBe(0o600);
		expect(readFileSync(`${conf()}.bak`, "utf8")).toBe("set -g mouse on");
	});

	it("leaves out what the user already set, and says what to add by hand", () => {
		writeFileSync(
			conf(),
			[
				"set -g status-right 'mine'",
				"set-option -g status-interval 15",
				"set -g pane-border-format '#{pane_index}'",
				"bind-key W choose-window",
				"bind -n D x",
			].join("\n"),
		);
		const p = plan();
		expect(p.block).not.toContain("status-right");
		expect(p.block).not.toContain("status-interval");
		expect(p.block).not.toContain("bind W");
		expect(p.block).not.toContain("pane-border-format");
		expect(p.block).toContain("set -g pane-border-status top");
		expect(p.block).toContain("bind D "); // `-n D` is the root table, not prefix + D
		expect(p.manual).toEqual([
			expect.stringContaining("sets status-right; add  #("),
			expect.stringContaining("include #{pane_title}"),
			expect.stringContaining("already binds prefix + W"),
		]);
	});

	it("uses other keys, and refuses bad ones", () => {
		expect(plan({ triageKey: "M-d", listKey: "C-w" }).block).toMatch(/bind M-d [^\n]*triage'\nbind C-w /);
		expect(() => plan({ triageKey: "D; run-shell x" })).toThrow("not a tmux key name");
		expect(() => plan({ triageKey: "D", listKey: "D" })).toThrow("must differ");
		expect(() => plan({ jumpKey: "W" })).toThrow("must differ");
		expect(plan({ jumpKey: "M-s" }).block).toContain("bind M-s display-popup -E -w 60% -h 40%");
		expect(plan({ openKey: "M-n" }).block).toContain("bind M-n display-popup -E -d");
		expect(plan({ triageKey: "T" }).block).toContain("status --tmux --notify --triage-key T)");
		expect(() => plan({ openKey: "S" })).toThrow("must differ");
		expect(() => plan({ briefKey: "N" })).toThrow("must differ");
		expect(plan({ briefKey: "M-b" }).block).toContain("bind M-b display-popup -E -w 80% -h 80%");
	});

	it("replaces its own block in place on a rerun with other keys", () => {
		writeFileSync(conf(), "set -g mouse on\n");
		applySetup(plan());
		writeFileSync(conf(), `${readFileSync(conf(), "utf8")}set -g history-limit 5000\n`);
		const p = plan({ triageKey: "T" });
		expect(p.blockState).toBe("different");
		applySetup(p);
		const text = readFileSync(conf(), "utf8");
		expect(text.split(BLOCK_BEGIN)).toHaveLength(2);
		expect(text).toContain("bind T display-popup");
		expect(text).toContain("set -g history-limit 5000");
	});

	it("leaves a foreign ~/.local/bin/desk alone and warns", () => {
		mkdirSync(join(home, ".local", "bin"), { recursive: true });
		writeFileSync(join(home, ".local", "bin", "desk"), "someone else's");
		const p = plan();
		expect(p.linkState).toBe("other");
		expect(p.warnings).toEqual(expect.arrayContaining([expect.stringContaining("is not this desk")]));
		applySetup(p);
		expect(readFileSync(join(home, ".local", "bin", "desk"), "utf8")).toBe("someone else's");
	});

	it("warns when the CLI is under node_modules or ~/.local/bin is not on PATH", () => {
		const nm = join(home, "node_modules", "x", "desk.mjs");
		mkdirSync(join(home, "node_modules", "x"), { recursive: true });
		writeFileSync(nm, "");
		const p = planSetup({ env: env(), home, binPath: nm });
		expect(p.warnings.join("\n")).toContain("under node_modules");
		expect(p.warnings.join("\n")).toContain("is not on your PATH");
		const onPath = planSetup({ env: env({ PATH: `/usr/bin:${join(home, ".local", "bin")}` }), home, binPath: bin });
		expect(onPath.warnings).toEqual([]);
	});

	it("refuses a home path that is unsafe inside tmux config", () => {
		const odd = join(home, "it's");
		mkdirSync(odd);
		expect(() => planSetup({ env: env(), home: odd, binPath: bin })).toThrow("does not write into tmux config");
	});
});

describe("remove", () => {
	it("removes only its own link and block, and keeps the rest of the config", () => {
		writeFileSync(conf(), "set -g mouse on\n");
		applySetup(plan());
		const p = planRemove({ env: env(), home, binPath: bin });
		expect(p).toMatchObject({ removeLink: true, removeBlock: true });
		applyRemove(p);
		expect(readFileSync(conf(), "utf8")).toBe("set -g mouse on\n");
		expect(existsSync(join(home, ".local", "bin", "desk"))).toBe(false);
		expect(planRemove({ env: env(), home, binPath: bin })).toMatchObject({ removeLink: false, removeBlock: false });
	});

	it("keeps a link that points somewhere else", () => {
		mkdirSync(join(home, ".local", "bin"), { recursive: true });
		symlinkSync("/usr/bin/env", join(home, ".local", "bin", "desk"));
		expect(planRemove({ env: env(), home, binPath: bin }).removeLink).toBe(false);
	});
});

describe("splitBlock and reloadTmux", () => {
	it("ignores an unterminated block", () => {
		expect(splitBlock(`a\n${BLOCK_BEGIN}\nb`).block).toBeUndefined();
	});

	it("tells the user to reload outside tmux", () => {
		expect(reloadTmux("/x/.tmux.conf", {})).toBe(
			"Run  tmux source-file /x/.tmux.conf  (or restart tmux) to load it.",
		);
	});
});
