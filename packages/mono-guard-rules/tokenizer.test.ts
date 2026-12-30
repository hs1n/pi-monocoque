import { describe, expect, it } from "vitest";
import { ParseError, parse, type Word } from "./rules.js";

const onlyCommand = (command: string) => {
	const parsed = parse(command);
	expect(parsed.commands).toHaveLength(1);
	return parsed.commands[0];
};

const onlyWord = (command: string): Word => {
	const words = onlyCommand(command).words;
	expect(words).toHaveLength(1);
	return words[0];
};

describe("parse: quoting and word flags", () => {
	it("decodes single, double and escaped quotes", () => {
		const words = parse(String.raw`echo 'a b' "c d" e\ f "x\"y" 'x\ny'`).commands[0].words;
		expect(words.map((w) => w.text)).toEqual(["echo", "a b", "c d", "e f", 'x"y', "x\\ny"]);
		expect(words.slice(1).every((w) => w.quoted)).toBe(true);
	});

	it("decodes ANSI-C quotes with simple, hex, octal and unicode escapes", () => {
		const words = parse(String.raw`echo $'a\tb' $'\x67' $'\147' $'\u0069' $'\U0001F600'`).commands[0].words;
		expect(words.map((w) => w.text)).toEqual(["echo", "a\tb", "g", "g", "i", "😀"]);
		expect(words.slice(1).every((w) => w.quoted)).toBe(true);
	});

	it("marks an undecodable ANSI-C escape dynamic", () => {
		const word = onlyWord(String.raw`$'\cGit'`);
		expect(word.dynamic).toBe(true);
		expect(word.text).toBe("\\cGit");
		expect(word.quoted).toBe(true);
	});

	it("treats $'...' inside double quotes as literal text", () => {
		expect(onlyWord(`"$'x'"`).text).toBe("$'x'");
	});

	it('treats $"..." as a double-quoted string', () => {
		const word = onlyWord('$"git"');
		expect(word.text).toBe("git");
		expect(word.quoted).toBe(true);
	});

	it("marks a leading unquoted tilde only", () => {
		const words = parse("~ ~/x '~' \\~ ~user").commands[0].words;
		expect(words.map((w) => w.tildeUnquoted)).toEqual([true, true, false, false, true]);
		expect(words.map((w) => w.text)).toEqual(["~", "~/x", "~", "~", "~user"]);
	});

	it("marks unquoted glob characters only", () => {
		const words = parse("a*b c?d e[f] '*' \\* \"*\"").commands[0].words;
		expect(words.map((w) => w.glob)).toEqual([true, true, true, false, false, false]);
	});

	it("marks process substitutions and records their bodies", () => {
		const parsed = parse("diff <(echo a) >(cat)");
		const words = parsed.commands[0].words;
		expect(words[1].text).toBe("/dev/fd/63");
		expect(words[1].procSub).toBe(true);
		expect(words[1].dynamic).toBe(true);
		expect(words[2].text).toBe("/dev/fd/63");
		expect(words[2].procSub).toBe(true);
		expect(parsed.nested).toEqual(["echo a", "cat"]);
	});
});

describe("parse: dynamic words", () => {
	it("marks variables, substitutions and backticks dynamic", () => {
		const parsed = parse("echo $VAR $" + "{HOME} $(pwd) `pwd` $1 $@");
		const words = parsed.commands[0].words;
		expect(words.map((w) => w.text)).toEqual(["echo", "$VAR", "$VAR", "$CMD", "$CMD", "$VAR", "$VAR"]);
		expect(words.slice(1).every((w) => w.dynamic)).toBe(true);
		expect(parsed.nested).toEqual(["pwd", "pwd"]);
	});

	it("records substitutions inside braces and arithmetic", () => {
		const braces = parse("echo $" + "{A:-$(git push)}");
		expect(braces.commands[0].words[1].dynamic).toBe(true);
		expect(braces.nested).toEqual(["git push"]);

		const arithmetic = parse("echo $(( $(git push) + 1 ))");
		expect(arithmetic.commands[0].words[1].text).toBe("$CMD");
		expect(arithmetic.commands[0].words[1].dynamic).toBe(true);
		expect(arithmetic.nested).toEqual(["git push"]);
	});

	it("marks brace expansion dynamic", () => {
		expect(onlyWord("{a,b}").dynamic).toBe(true);
		expect(onlyWord("{a,b}").text).toBe("{a,b}");
		expect(onlyWord("{1..3}").dynamic).toBe(true);
		expect(onlyWord("{a}").dynamic).toBe(false);
		expect(parse("{a, b}").commands[0].words.every((w) => !w.dynamic)).toBe(true);
	});
});

describe("parse: redirects and heredocs", () => {
	it("records every redirect operator and target", () => {
		const parsed = parse("cmd < in > out >> app 2>&1 <&3 <> both >| force <<< here &> both2 &>> app2");
		expect(parsed.commands[0].redirects.map((r) => r.op)).toEqual([
			"<",
			">",
			">>",
			">&",
			"<&",
			"<>",
			">|",
			"<<<",
			"&>",
			"&>>",
		]);
		expect(parsed.commands[0].redirects.map((r) => r.target.text)).toEqual([
			"in",
			"out",
			"app",
			"1",
			"3",
			"both",
			"force",
			"here",
			"both2",
			"app2",
		]);
	});

	it("reads quoted heredoc bodies without substitutions", () => {
		const parsed = parse("cat <<'EOF'\n$(git push) `pwd`\nEOF");
		expect(parsed.commands[0].words.map((w) => w.text)).toEqual(["cat"]);
		expect(parsed.commands[0].redirects).toEqual([]);
		expect(parsed.commands[0].heredocs).toEqual(["$(git push) `pwd`"]);
		expect(parsed.nested).toEqual([]);
	});

	it("reads unquoted heredoc bodies and records their substitutions", () => {
		const parsed = parse("cat <<EOF\n$(git push) `pwd`\nEOF");
		expect(parsed.commands[0].heredocs).toEqual(["$(git push) `pwd`"]);
		expect(parsed.nested).toEqual(["git push", "pwd"]);
	});

	it("strips leading tabs for <<- and keeps them otherwise", () => {
		const stripped = parse("cat <<-EOF\n\tone\n\t\ttwo\n\tEOF");
		expect(stripped.commands[0].heredocs).toEqual(["one\ntwo"]);
		const kept = parse("cat <<EOF\n\tone\nEOF");
		expect(kept.commands[0].heredocs).toEqual(["\tone"]);
	});
});

describe("parse: operators, flags and comments", () => {
	it("splits on logical operators, semicolons, newlines and background jobs", () => {
		const parsed = parse("a || b && c; d\ne & f");
		expect(parsed.commands.map((c) => c.words[0].text)).toEqual(["a", "b", "c", "d", "e", "f"]);
		expect(parsed.commands.map((c) => c.subshell)).toEqual([false, false, false, false, true, false]);
		expect(parsed.commands.map((c) => c.pipedInto)).toEqual([false, false, false, false, false, false]);
	});

	it("marks both pipe members as subshell and the second as pipedInto", () => {
		const parsed = parse("a | b");
		expect(parsed.commands.map((c) => c.words[0].text)).toEqual(["a", "b"]);
		expect(parsed.commands[0].pipedInto).toBe(false);
		expect(parsed.commands[0].subshell).toBe(true);
		expect(parsed.commands[1].pipedInto).toBe(true);
		expect(parsed.commands[1].subshell).toBe(true);
	});

	it("treats |& as a pipe and skips comments at command start", () => {
		const parsed = parse("# comment\nls |& cat");
		expect(parsed.commands.map((c) => c.words[0].text)).toEqual(["ls", "cat"]);
		expect(parsed.commands[1].pipedInto).toBe(true);
	});

	it("records a parenthesized group as nested, with an empty command in its place", () => {
		const parsed = parse("(cd a && ls)");
		expect(parsed.commands.map((c) => c.words)).toEqual([[]]);
		expect(parsed.nested).toEqual(["cd a && ls"]);
	});
});

describe("parse: ParseError paths", () => {
	const fails = (command: string, message: string) => {
		expect(() => parse(command)).toThrow(ParseError);
		expect(() => parse(command)).toThrow(message);
	};

	it("throws on unclosed quotes", () => {
		fails("echo 'unclosed", "an unclosed quote");
		fails('echo "unclosed', "an unclosed quote");
		fails("echo $'unclosed", "an unclosed quote");
	});

	it("throws on unclosed substitutions and groupings", () => {
		fails("echo $(unclosed", "an unclosed `(`");
		fails("echo `unclosed", "an unclosed backtick");
		fails("echo ${FOO", "an unclosed `${`");
		fails("(unclosed", "an unclosed `(`");
	});

	it("throws on unclosed heredocs and missing redirect targets", () => {
		fails("cat <<EOF\nno end", "a heredoc with no `EOF` line");
		fails("cat <<EOF", "a heredoc with no `EOF` line");
		fails("cat <<-EOF\nno end", "a heredoc with no `EOF` line");
		fails("cat <<", "a heredoc with no delimiter");
		fails("echo >", "`>` with no target");
		fails("echo <<<", "`<<<` with no target");
	});

	it("throws on shell syntax it does not follow", () => {
		fails("a ;; b", "`;;` (case)");
		fails("f() { true; }", "`(` after a word (a function definition?)");
		fails("ls | (cat)", "a pipe into a compound command");
		fails("ls | if true; then cat; fi", "a pipe into a compound command");
		fails("ls )", "an unmatched `)`");
		fails("| ls", "an empty command in a pipeline");
	});
});
