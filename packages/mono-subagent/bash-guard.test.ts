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
