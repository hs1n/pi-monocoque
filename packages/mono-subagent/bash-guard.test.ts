import { describe, expect, it } from "vitest";
import { checkReadOnlyCommand } from "./bash-guard.js";

const allowed = (command: string) => checkReadOnlyCommand(command).ok;

describe("checkReadOnlyCommand", () => {
	it.each([
		"git log --oneline -20",
		"git --no-pager show --stat abc123",
		"git -C packages/x diff main -- a.ts",
		"git log --oneline --all --grep='fix | feat' -- src/",
		"git show abc123 -- src/a.ts | head -50",
		"git branch -a",
		"git branch -av",
		"git branch --list 'feat/*'",
		"git branch -l feat/x",
		"git branch --merged main",
		"git status --short && git diff --stat",
		"ls -la src; wc -l a.ts b.ts",
		"grep -rn 'a > b' src | sort | head",
		'rg -n "x\\|y" packages',
		"find . -name '*.ts' -not -path './node_modules/*'",
		"cat a.ts 2>/dev/null",
		"git log 2>&1 | tail -5",
		"cd packages/x && git log -3",
		"grep '$(foo)' f",
		"grep '`x' f",
		"find . -name x # -delete",
		"grep 'a $VAR' f",
		"tail -n 5 app.log",
		"tail +5 app.log",
		"tree -H . src",
	])("allows %s", (command) => {
		expect(checkReadOnlyCommand(command)).toEqual({ ok: true });
	});

	it.each([
		["rm -rf src", "not on the read-only command list"],
		["echo x > a.ts", "redirection"],
		["cat a >> b", "redirection"],
		["cat < a", "redirection"],
		["git log > out.txt", "redirection"],
		["diff <(ls a) <(ls b)", "redirection"],
		["echo $(rm a)", "command substitution"],
		["echo `rm a`", "command substitution"],
		["ls & rm a", "background"],
		["ls | xargs rm", "not on the read-only command list"],
		["ls && rm a", "not on the read-only command list"],
		["ls; touch a", "not on the read-only command list"],
		["ls\nrm a", "not on the read-only command list"],
		["GIT_EXTERNAL_DIFF=x git diff", "variable assignment"],
		["sed -i s/a/b/ f", "not on the read-only command list"],
		["npm test", "not on the read-only command list"],
		["npx vitest run", "not on the read-only command list"],
		["find . -name x -delete", "find -delete"],
		["find . -exec rm {} ;", "find -exec"],
		["sort -o out in", "sort -o"],
		["sort -no out in", "sort -o"],
		["sort --out=out in", "sort --output"],
		["git diff --out=patch.txt", "git diff --output"],
		["rg --pre ./x pat", "rg --pre"],
		["rg --hostname-bin=./x pat", "rg --hostname-bin"],
		["file -C -m magic", "file -C"],
		["git diff --output=patch.txt", "git diff --output"],
		["git grep -O vim x", "git grep -O"],
		["git shortlog -1 --output=src/index.ts HEAD", "git shortlog --output"],
		["git rev-list -1 --output=package.json HEAD", "git rev-list --output"],
		["git blame --output=README.md README.md", "git blame --output"],
		["git rev-list --ext-diff HEAD", "git rev-list --ext-diff"],
		["git commit -m x", "not a read-only git subcommand"],
		["git checkout main", "not a read-only git subcommand"],
		["git reset --hard", "not a read-only git subcommand"],
		["git branch -D old", "can change branches"],
		["git branch new-name", "can change branches"],
		["git branch --list -D old", "can change branches"],
		["git cat-file --filters HEAD:README.md", "can write files or run a program"],
		["git grep --textconv pattern", "can write files or run a program"],
		["git log --textconv", "can write files or run a program"],
		["git -c core.pager=sh log", "git option"],
		["git log $'--output=out.txt'", "variable expansion"],
		["find . -name '*.ts' $'-delete'", "variable expansion"],
		["find . -name '*.ts' $x", "variable expansion"],
		["printf -v x -- -delete; find . -name '*.ts' $x", "variable expansion"],
		["printf -v x -- -delete; find . -name '*.ts'", "printf -v"],
		["/bin/rm a", "not on the read-only command list"],
		["tail -f app.log", "tail -f"],
		["tail -F app.log", "tail -F"],
		["tail --follow=name app.log", "tail --follow"],
		["tail --fol app.log", "tail --follow"],
		["tail -5f app.log", "tail -f"],
		["tail +1f app.log", "never stops"],
		["tree -R -H . src", "tree -R"],
		["tree -aR src", "tree -R"],
		["'unclosed", "unclosed quote"],
		["", "empty command"],
	])("blocks %s", (command, reason) => {
		const verdict = checkReadOnlyCommand(command);
		expect(verdict.ok).toBe(false);
		if (!verdict.ok) expect(verdict.reason).toContain(reason);
	});

	it("does not treat an operator inside quotes as a separator", () => {
		expect(allowed("grep -n 'a; rm b' f")).toBe(true);
		expect(allowed('grep -n "x && touch y" f')).toBe(true);
	});

	it("blocks command substitution even inside double quotes", () => {
		expect(allowed('grep "$(rm a)" f')).toBe(false);
	});
});

describe("checkReadOnlyCommand — the environment", () => {
	it.each([
		"jq -n env",
		"jq -n 'env'",
		"jq -n env.OPENAI_API_KEY",
		"jq -n 'env | keys'",
		"jq '$ENV' package.json",
		"jq -n '$ENV.X'",
		'jq -n "\\$ENV"',
		"jq -n '$ ENV'",
		"jq -n '{$ENV}'",
		"jq -n 'null // env'",
		"jq -n '.a//env'",
		"jq -n '\"\\(env)\"'",
		"jq -n '@base64 \"\\($ENV)\"'",
		"jq -n 'e''nv'",
		"jq -n '..env'",
		"jq -r '.scripts | env' package.json",
		"cat package.json | jq env",
		"jq -n --indent 2 env",
	])("denies %s", (command) => {
		const verdict = checkReadOnlyCommand(command);
		expect(verdict.ok).toBe(false);
		if (!verdict.ok) expect(verdict.reason).toContain("environment");
	});

	it.each([
		["jq -n -f prog.jq", "jq -f"],
		["jq -nf prog.jq", "jq -f"],
		["jq --from-file prog.jq f.json", "jq --from-file"],
		["jq --from-file=prog.jq f.json", "jq --from-file"],
		["jq -n {e,x}nv", "brace"],
		['jq -n "e\\\nnv"', "environment"],
	])("denies %s", (command, reason) => {
		const verdict = checkReadOnlyCommand(command);
		expect(verdict.ok).toBe(false);
		if (!verdict.ok) expect(verdict.reason).toContain(reason);
	});

	it.each([
		"env",
		"printenv",
		"printenv HOME",
		"set",
		"export -p",
		"declare -x",
		"awk 'BEGIN{print ENVIRON[\"X\"]}'",
		"ps eww",
		"git var -l",
		"node -p process.env",
	])("denies %s (not on the allowlist)", (command) => {
		expect(checkReadOnlyCommand(command).ok).toBe(false);
	});

	it.each([
		"jq .env package.json",
		"jq '.env' package.json",
		"jq '.scripts' package.json",
		"jq '.config.env' package.json",
		"jq '.config.env.HOME' package.json",
		"jq '.[\"env\"]' package.json",
		"jq '.\"env\"' package.json",
		"jq '.environment' package.json",
		"jq '$env' package.json",
		"jq '{a, b}' package.json",
		"jq .version packages/*/package.json",
		"jq -r '.name' package.json",
		"jq --arg n v '.items[].key' package.json",
		"jq -e '.ok' package.json",
		"cat .env.example",
		"grep -rn env src",
		"echo env",
	])("allows %s", (command) => {
		expect(checkReadOnlyCommand(command)).toEqual({ ok: true });
	});
});

describe("checkReadOnlyCommand — brace expansion", () => {
	it.each([
		"find . -{delete,print}",
		"find . {-delete,-print}",
		"sort -{o,x} out.txt in.txt",
		"ls {a,b}",
		"cat file{1..3}",
	])("denies the unquoted brace in %s", (command) => {
		const verdict = checkReadOnlyCommand(command);
		expect(verdict.ok).toBe(false);
		expect(verdict.ok ? "" : verdict.reason).toContain("brace");
	});

	it.each(["grep -rn '{a,b}' src", 'grep -n "x{2,3}" a.ts', "git log --format='{%h}'", "ls {}"])(
		"allows %s",
		(command) => {
			expect(allowed(command)).toBe(true);
		},
	);
});

describe("checkReadOnlyCommand — words that bash rewrites after the check", () => {
	it.each([
		"true () (touch x); true",
		"ls () (touch x); ls",
		"(touch x)",
		'find . -name ""{},-o,-delete}',
		'rg -e ""{},--pre=sh} -e x f',
		'git log -1 --grep ""{},--output=x}',
		"rg x *",
		"find . *",
		'find . ""*',
		"git log ?",
		"ls [a-]*",
		"echo data >&1\r",
		"echo data >\r/dev/null",
	])("denies %j", (command) => {
		expect(checkReadOnlyCommand(command).ok).toBe(false);
	});

	it.each([
		"grep -rn 'a(b)' src",
		"find . -name '*.ts'",
		"ls ./*.md",
		"ls src/*.ts",
		"ls {}",
		"git log --oneline -5 2>/dev/null",
		"git status >/dev/null && git diff --stat",
	])("allows %j", (command) => {
		expect(allowed(command)).toBe(true);
	});
});
