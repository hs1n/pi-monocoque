import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	BRIEF_DIRS_EVENT,
	type BriefDirsRequest,
	briefPromptSection,
	collectBriefDirs,
	loadBriefs,
	parseBrief,
	unknownBriefMessage,
} from "./briefs.js";

let home: string;

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "mono-briefs-"));
});

afterEach(() => {
	rmSync(home, { recursive: true, force: true });
});

function briefFile(dir: string, name: string, profile: string, description: string, body = "Do the thing.") {
	mkdirSync(dir, { recursive: true });
	writeFileSync(
		join(dir, `${name}.md`),
		`---\nname: ${name}\nprofile: ${profile}\ndescription: ${description}\n---\n\n${body}\n`,
	);
}

describe("parseBrief", () => {
	it("reads name, profile, description and body", () => {
		const brief = parseBrief("---\nname: a\nprofile: worker\ndescription: Fix it.\n---\n\nBody.\n", "a", "/x/a.md");
		expect(brief).toEqual({ name: "a", profile: "worker", description: "Fix it.", body: "Body.", path: "/x/a.md" });
	});

	it("rejects a wrong name, an unknown profile, an empty description, an empty body and bad YAML", () => {
		expect(parseBrief("---\nname: b\nprofile: scout\ndescription: d\n---\nx", "a", "p")).toMatch(/name must be "a"/);
		expect(parseBrief("---\nname: a\nprofile: boss\ndescription: d\n---\nx", "a", "p")).toMatch(/profile/);
		expect(parseBrief("---\nname: a\nprofile: scout\n---\nx", "a", "p")).toMatch(/description/);
		expect(parseBrief("---\nname: a\nprofile: scout\ndescription: d\n---\n", "a", "p")).toMatch(/no body/);
		expect(parseBrief("---\nname: [a\n---\nx", "a", "p")).toMatch(/invalid frontmatter/);
		expect(parseBrief("no frontmatter", "a", "p")).toMatch(/name must be/);
	});
});

describe("brief registry", () => {
	it("finds a brief in a registered directory", () => {
		const dir = join(home, "ext-briefs");
		briefFile(dir, "scope-tracer", "scout", "Trace scope.");
		const registry = loadBriefs([dir], join(home, "cwd"));
		expect(registry.briefs.get("scope-tracer")).toMatchObject({ profile: "scout", description: "Trace scope." });
	});

	it("lets .mono/briefs override a registered brief and .rpiv/briefs by name", () => {
		const dir = join(home, "ext-briefs");
		const cwd = join(home, "cwd");
		briefFile(dir, "scope-tracer", "scout", "From the extension.");
		briefFile(dir, "other", "scout", "Untouched.");
		briefFile(join(cwd, ".rpiv", "briefs"), "scope-tracer", "scout", "From the legacy directory.");
		briefFile(join(cwd, ".rpiv", "briefs"), "legacy-only", "worker", "Legacy only.");
		briefFile(join(cwd, ".mono", "briefs"), "scope-tracer", "worker", "From the project.");
		const { briefs } = loadBriefs([dir], cwd);
		expect(briefs.get("scope-tracer")).toMatchObject({ profile: "worker", description: "From the project." });
		expect(briefs.get("other")?.description).toBe("Untouched.");
		expect(briefs.get("legacy-only")?.description).toBe("Legacy only.");
	});

	it("records a broken file as a problem and keeps the others", () => {
		const dir = join(home, "ext-briefs");
		briefFile(dir, "good", "scout", "Good.");
		writeFileSync(join(dir, "bad.md"), "---\nname: bad\nprofile: boss\ndescription: d\n---\nx");
		const registry = loadBriefs([dir, join(home, "missing")], join(home, "cwd"));
		expect([...registry.briefs.keys()]).toEqual(["good"]);
		expect(registry.problems).toEqual([{ path: join(dir, "bad.md"), reason: expect.stringMatching(/profile/) }]);
		const message = unknownBriefMessage("nope", registry);
		expect(message).toContain('Unknown brief "nope".');
		expect(message).toContain("- good (scout): Good.");
		expect(message).toContain(join(dir, "bad.md"));
	});

	it("says so when no briefs are available", () => {
		expect(unknownBriefMessage("x", { briefs: new Map(), problems: [] })).toContain("No briefs are available.");
	});
});

describe("collectBriefDirs", () => {
	it("collects the directories that listeners push, whenever they subscribed", () => {
		const events = createEventBus();
		events.on(BRIEF_DIRS_EVENT, (req) => void (req as BriefDirsRequest).dirs.push("/a"));
		expect(collectBriefDirs({ events })).toEqual(["/a"]);
		// A provider that subscribes later is seen at the next dispatch.
		events.on(BRIEF_DIRS_EVENT, (req) => void (req as BriefDirsRequest).dirs.push("/b"));
		expect(collectBriefDirs({ events })).toEqual(["/a", "/b"]);
	});

	it("returns no directories when the bus throws or a listener pushes junk", () => {
		const broken = {
			emit: () => {
				throw new Error("inactive");
			},
			on: () => () => {},
		};
		expect(collectBriefDirs({ events: broken })).toEqual([]);
		const events = createEventBus();
		events.on(BRIEF_DIRS_EVENT, (req) => void (req as { dirs: unknown[] }).dirs.push(42, ""));
		expect(collectBriefDirs({ events })).toEqual([]);
	});
});

describe("briefPromptSection", () => {
	it("puts the body under a Brief heading and keeps the read-only rule above the brief", () => {
		const section = briefPromptSection({ name: "scope-tracer", body: "Trace it." });
		expect(section.startsWith("# Brief: scope-tracer\n")).toBe(true);
		expect(section).toContain("A read-only rule of the profile always wins.");
		expect(section.endsWith("Trace it.")).toBe(true);
	});
});
