/**
 * secret-paths tests — the secret-path deny list of the read-only profiles.
 *
 * test/setup.ts points HOME at a temp folder, so every "~/.ssh" here is a
 * fake folder under that temp HOME. No test touches the real home.
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ToolCallEvent } from "@earendil-works/pi-coding-agent";
import { createMockPi } from "@hs1n/rpiv-test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkSecretCommand, readOnlyBashGuard } from "./bash-guard.js";
import { PROFILES } from "./profiles.js";
import { checkSecretPath, checkSecretToolInput, isSecretPath, SECRET_PATH_RULES } from "./secret-paths.js";

let home: string;
let cwd: string;
let outside: string;

beforeEach(() => {
	home = homedir();
	mkdirSync(join(home, ".ssh"), { recursive: true });
	writeFileSync(join(home, ".ssh", "id_ed25519"), "key");
	writeFileSync(join(home, ".ssh", "config"), "Host x");
	writeFileSync(join(home, ".netrc"), "machine x");
	mkdirSync(join(home, ".aws"), { recursive: true });
	writeFileSync(join(home, ".aws", "credentials"), "[default]");
	cwd = join(home, "work", "repo");
	mkdirSync(join(cwd, "src"), { recursive: true });
	writeFileSync(join(cwd, "src", "a.ts"), "x");
	writeFileSync(join(cwd, ".env.example"), "A=");
	writeFileSync(join(home, "work", ".env"), "SECRET=1");
	outside = mkdtempSync(join(tmpdir(), "secret-paths-outside-"));
});

afterEach(() => {
	rmSync(join(home, ".ssh"), { recursive: true, force: true });
	rmSync(join(home, ".aws"), { recursive: true, force: true });
	rmSync(join(home, ".netrc"), { force: true });
	rmSync(join(home, "work"), { recursive: true, force: true });
	rmSync(outside, { recursive: true, force: true });
});

const denied = (raw: string) => !checkSecretPath(raw, cwd).ok;
const deniedCommand = (command: string) => !checkSecretCommand(command, cwd).ok;

describe("SECRET_PATH_RULES", () => {
	it("is one exported list that names the home entries and the file names", () => {
		expect(SECRET_PATH_RULES.homeEntries).toEqual(
			expect.arrayContaining([".ssh", ".aws", ".gnupg", ".config/gh", ".netrc", ".pi/agent/auth.json"]),
		);
		expect(SECRET_PATH_RULES.homeEntries).toEqual(expect.arrayContaining([".docker/config.json", ".kube/config"]));
	});
});

describe("isSecretPath", () => {
	it.each([
		"~/.ssh",
		"~/.ssh/id_ed25519",
		"~/.aws/credentials",
		"~/.gnupg/pubring.kbx",
		"~/.config/gh/hosts.yml",
		"~/.netrc",
		"~/.pi/agent/auth.json",
		"~/.docker/config.json",
		"~/.kube/config",
		"/srv/app/.env",
		"/srv/app/.env.local",
		"/srv/app/.env.production",
		"/srv/tls/server.pem",
		"/srv/tls/server.key",
		"/tmp/id_rsa",
		"/tmp/id_rsa.pub",
		"/tmp/id_ed25519_work",
		"~/.SSH/config",
		"/srv/app/.ENV",
		"/proc/self/environ",
		"/proc/1/environ",
		"/proc/thread-self/environ",
		"/proc/self/task/7/environ",
		"/proc/*/environ",
	])("treats %s as secret", (raw) => {
		const abs = raw.startsWith("~/") ? join(home, raw.slice(2)) : raw;
		expect(isSecretPath(abs)).toBe(true);
	});

	it.each([
		"/srv/app/.env.example",
		"/srv/app/.env.sample",
		"/srv/app/src/env.ts",
		"/srv/app/.environment",
		"~/.config/other/x",
		"~/.sshx",
		"~/.pi/agent/settings.json",
		"/srv/app/keys.ts",
		"/proc/cpuinfo",
		"/srv/app/environ",
	])("does not treat %s as secret", (raw) => {
		const abs = raw.startsWith("~/") ? join(home, raw.slice(2)) : raw;
		expect(isSecretPath(abs)).toBe(false);
	});
});

describe("checkSecretPath — resolution", () => {
	it("resolves ~ and a relative ../.env against the child cwd", () => {
		expect(denied("~/.ssh/id_ed25519")).toBe(true);
		expect(denied("~")).toBe(false);
		expect(denied("../.env")).toBe(true);
		expect(denied("src/a.ts")).toBe(false);
		expect(denied(".env.example")).toBe(false);
	});

	it("follows a symlink into ~/.ssh", () => {
		symlinkSync(join(home, ".ssh"), join(cwd, "keys"));
		symlinkSync(join(home, ".ssh", "config"), join(cwd, "notes.txt"));
		expect(denied("keys/config")).toBe(true);
		expect(denied("keys")).toBe(true);
		expect(denied("notes.txt")).toBe(true);
	});

	it("follows a symlink with an allowed name to a secret name", () => {
		rmSync(join(cwd, ".env.example"));
		symlinkSync(join(home, "work", ".env"), join(cwd, ".env.example"));
		expect(denied(".env.example")).toBe(true);
	});

	it("follows a symlink before `..`, as the kernel does", () => {
		mkdirSync(join(home, ".aws", "sub"));
		symlinkSync(join(home, ".aws", "sub"), join(cwd, "link"));
		expect(denied("link/../credentials")).toBe(true);
	});

	it("matches a ~/.ssh that is itself a symlink to another folder", () => {
		rmSync(join(home, ".ssh"), { recursive: true });
		mkdirSync(join(outside, "ssh-real"));
		writeFileSync(join(outside, "ssh-real", "config"), "Host x");
		symlinkSync(join(outside, "ssh-real"), join(home, ".ssh"));
		expect(checkSecretPath(join(realpathSync(outside), "ssh-real", "config"), cwd).ok).toBe(false);
	});

	it("names the path and tells the child not to try another way", () => {
		const verdict = checkSecretPath("~/.netrc", cwd);
		expect(verdict.ok).toBe(false);
		if (!verdict.ok) {
			expect(verdict.reason).toContain("~/.netrc");
			expect(verdict.reason).toContain("secret");
		}
	});
});

describe("checkSecretCommand — bash path arguments", () => {
	it("does not expand a git ref glob as a path, also in a folder with a secret file", () => {
		writeFileSync(join(cwd, "id_rsa"), "key");
		expect(deniedCommand("cat *")).toBe(true);
		for (const command of [
			"git log --branches=*",
			"git log --glob=*",
			"git rev-list --tags=* --remotes=* --exclude=*",
		]) {
			expect(deniedCommand(command)).toBe(false);
		}
	});

	it.each([
		"cat ~/.ssh/id_ed25519",
		"head -5 ~/.aws/credentials",
		"cat ../.env",
		"grep -r token ~/.ssh",
		"grep token ~/.netrc",
		"rg -n x ~/.aws",
		"ls ~/.ssh",
		"ls -la ~/.ssh/",
		"find ~/.ssh -type f",
		"cd ~ && cat .netrc",
		"cd ~ && cat .aws/credentials",
		"cd && cat .netrc",
		"cd ~/.ssh",
		"cd .. && cat .env",
		"git -C ~ show HEAD:.netrc",
		"git show HEAD:.env",
		"git diff --no-index ~/.ssh/config src/a.ts",
		"git log -- .env",
		"grep -f ~/.ssh/config src/a.ts",
		"grep --file=~/.netrc src/a.ts",
		"jq -f ~/.netrc src/a.ts",
		"cat ~/.ss*/id_*",
		"cat ~/.s?h/config",
		"cat ~/.{ssh,x}/config",
		"cat ../.en*",
		"cat ~user/.ssh/id_rsa",
		"diff ~/.netrc src/a.ts",
		"wc -c ~/.SSH/config",
		"sort ~/.aws/credentials | head",
		"rg -g .env x",
		"rg --glob=**/.env x",
		"grep -e x ~/.netrc",
		"grep -rne x ~/.ssh",
		"cd -- ~ && cat .netrc",
		"cd a; cd b; cd c; cd d; cd e; cd ~; cat .netrc",
		"grep --reg=. .env",
		"git show :0:.env",
		"rg -g '*.{pem,key}' x",
		"cat /proc/self/environ",
		"head -c 4000 /proc/1/environ",
		"grep -a KEY /proc/self/environ",
		"jq -R . /proc/self/environ",
		"jq -n --rawfile e /proc/self/environ '.'",
		"cd /proc/self && cat environ",
		"cat /proc/self/../self/environ",
		"cat /proc/{self,1}/environ",
		"git grep --no-index -n KEY .env",
		"git grep -n KEY .env",
		"git blame -S.env README.md",
		"git blame -wS.env README.md",
		"git log -L1,5:.env",
		"git log -L/a=b/,+5:.env",
		"git ls-files --exclude-from=.env",
		"git grep -f.env src",
		"git blame -n .env",
		"git blame --contents=~/.ssh/id_rsa README.md",
		"git blame --cont=~/.ssh/id_rsa README.md",
		"git -C src blame --contents=../.env README.md",
	])("denies %s", (command) => {
		expect(deniedCommand(command)).toBe(true);
	});

	it.each([
		"cat src/a.ts",
		"grep -rn '\\.env' src",
		"grep -rn .env src",
		"rg id_rsa src",
		"grep -e .env src",
		"jq .env src/a.ts",
		"find . -name .env",
		"find . -name '*.pem'",
		"echo ~/.ssh/id_rsa",
		"basename ~/.netrc",
		"cat .env.example",
		"cat ./*",
		"ls ~",
		"git log --oneline -5",
		"git grep .env",
		"cd src && cat a.ts",
		"head -n 5 src/a.ts",
		"grep -r --exclude=.env x .",
		"git log --grep=.env",
		"git log -S .env",
		"git log -n 5 -- src",
		"git grep -n KEY src",
		"git blame --contents=src/a.ts src/a.ts",
		"git log -S=.env",
		"git log -G'key=.env'",
		"git ls-files --exclude=.env",
		"git log -L1,5:src/a.ts",
		"git blame -Ssrc/revs README.md",
		"jq '.id // .key' src/a.ts",
		"jq --arg n v '.items[].key' src/a.ts",
	])("allows %s", (command) => {
		expect(checkSecretCommand(command, cwd)).toEqual({ ok: true });
	});

	it("denies a cd to a glob, which the guard cannot track", () => {
		expect(deniedCommand(`cd ${join(home, "..")}/*${home.slice(-3)} && cat .netrc`)).toBe(true);
	});

	it("keeps a pattern that names a path as a path", () => {
		expect(deniedCommand("grep x ~/.netrc")).toBe(true);
		expect(deniedCommand("grep ~/.netrc src")).toBe(true);
	});
});

type ToolHandler = (event: ToolCallEvent) => Promise<{ block?: boolean; reason?: string } | undefined>;

function toolCall(toolName: string, input: Record<string, unknown>): ToolCallEvent {
	return { toolName, toolCallId: "call-1", input } as unknown as ToolCallEvent;
}

function guardHandler(profile: "scout" | "reviewer" = "scout"): ToolHandler {
	const { pi, captured } = createMockPi();
	const extension = readOnlyBashGuard(profile, cwd);
	if (typeof extension === "function") throw new Error("expected an inline extension object");
	extension.factory(pi as unknown as ExtensionAPI);
	const handlers = captured.events.get("tool_call") ?? [];
	expect(handlers).toHaveLength(1);
	return handlers[0] as unknown as ToolHandler;
}

describe("checkSecretToolInput — Pi read, grep, find and ls", () => {
	it.each([
		["read", { path: "~/.ssh/id_ed25519" }],
		["read", { path: "@~/.netrc" }],
		["read", { path: "../.env" }],
		["read", { path: `file://${join(homedir(), ".netrc")}` }],
		["grep", { pattern: "x", path: "~/.aws" }],
		["grep", { pattern: "x", glob: ".env" }],
		["grep", { pattern: "x", glob: "**/.env.local" }],
		["grep", { pattern: "x", glob: "*.pem" }],
		["grep", { pattern: "x", path: "~", glob: ".ssh/**" }],
		["grep", { pattern: "x", glob: "*.{pem,key}" }],
		["grep", { pattern: "x", glob: "{.env,x}" }],
		["grep", { pattern: "x", glob: "prod*.pem" }],
		["grep", { pattern: "x", glob: ".env.prod*" }],
		["find", { pattern: "*", path: "~/.ssh" }],
		["ls", { path: "~/.gnupg" }],
	])("denies %s %j", (toolName, input) => {
		expect(checkSecretToolInput(toolName, input, cwd)?.ok).toBe(false);
	});

	it.each([
		["read", { path: "src/a.ts" }],
		["read", { path: ".env.example" }],
		["grep", { pattern: "\\.env", path: "src" }],
		["grep", { pattern: "x", glob: "*.ts" }],
		["grep", { pattern: "x", glob: "!.env" }],
		["grep", { pattern: "x" }],
		["find", { pattern: "**/.env" }],
		["ls", {}],
		["web_fetch", { url: "https://example.com" }],
	])("allows %s %j", (toolName, input) => {
		const verdict = checkSecretToolInput(toolName, input, cwd);
		expect(verdict === undefined || verdict.ok).toBe(true);
	});
});

describe("readOnlyBashGuard — the secret-path check through the real handler", () => {
	it.each([
		["read", { path: "~/.ssh/id_ed25519" }],
		["grep", { pattern: "x", path: "~/.aws" }],
		["find", { pattern: "*", path: "~/.ssh" }],
		["ls", { path: "~/.ssh" }],
		["bash", { command: "cat ~/.netrc" }],
	])("blocks %s %j with a secret-path reason", async (toolName, input) => {
		const result = await guardHandler()(toolCall(toolName, input));
		expect(result?.block).toBe(true);
		expect(result?.reason).toContain("secret path");
		expect(result?.reason).not.toContain("Use a read-only command");
	});

	it("blocks for the reviewer profile too", async () => {
		const result = await guardHandler("reviewer")(toolCall("read", { path: "~/.netrc" }));
		expect(result?.block).toBe(true);
		expect(result?.reason).toContain("reviewer");
	});

	it("allows a normal read, and keeps the read-only reason for a write command", async () => {
		const handler = guardHandler();
		expect(await handler(toolCall("read", { path: "src/a.ts" }))).toBeUndefined();
		const write = await handler(toolCall("bash", { command: "rm -rf src" }));
		expect(write?.reason).toContain("Use a read-only command");
	});

	it("still blocks $HOME before the secret check", async () => {
		const result = await guardHandler()(toolCall("bash", { command: "cat $HOME/.netrc" }));
		expect(result?.block).toBe(true);
		expect(result?.reason).toContain("variable expansion");
	});

	it("does not apply to the worker profile, which has its own guard", () => {
		expect(PROFILES.worker.guard.name).not.toBe(PROFILES.scout.guard.name);
		expect(PROFILES.scout.guard.name).toBe(PROFILES.reviewer.guard.name);
	});
});
