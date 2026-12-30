// check-manifest.mjs — standing guard over the root `pi` manifest.
//
//   node scripts/check-manifest.mjs      (also a stage of `npm run check`)
//
// RULE
//   An extension package is a `packages/<dir>` whose own package.json has a
//   `pi.extensions` list. The root `pi.extensions` list must hold each entry of
//   each extension package, as `./packages/<dir>/<entry>`, and nothing else.
//   Each listed file must exist. The CORE list in scripts/fork-pi-install.sh
//   must name the same set of package directories.
//
// WHY
//   Pi treats a git clone's root as the package root, so the root manifest IS
//   the install. A new extension package that is not in the root list is
//   invisible to a root install, and nothing else tells you. The CORE list is
//   the per-package install route, and it has the same failure mode.
//
// Exit 0 = clean; exit 1 = one line per problem.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";

const INSTALL_SCRIPT = "scripts/fork-pi-install.sh";
const problems = [];

function readJson(path) {
	return JSON.parse(readFileSync(path, "utf8"));
}

function normalize(dir, entry) {
	return `./${posix.join("packages", dir, entry)}`;
}

// Expected: every entry of every extension package, keyed by its root form.
const expected = new Map();
for (const dir of readdirSync("packages").sort()) {
	const manifestPath = join("packages", dir, "package.json");
	if (!existsSync(manifestPath)) continue;
	const extensions = readJson(manifestPath).pi?.extensions;
	if (!Array.isArray(extensions)) continue;
	for (const entry of extensions) expected.set(normalize(dir, entry), dir);
}
if (expected.size === 0) problems.push("packages/*: no package has a pi.extensions list");

// Actual: the root manifest.
const rootList = readJson("package.json").pi?.extensions;
if (!Array.isArray(rootList)) {
	problems.push("package.json: pi.extensions is missing or not a list");
} else {
	const seen = new Set();
	for (const raw of rootList) {
		const entry = `./${posix.normalize(raw)}`;
		if (seen.has(entry)) problems.push(`package.json: pi.extensions: duplicate entry ${raw}`);
		seen.add(entry);
		if (!expected.has(entry)) problems.push(`package.json: pi.extensions: ${raw} is not an extension package entry`);
		if (!existsSync(entry)) problems.push(`package.json: pi.extensions: ${raw} does not exist`);
	}
	for (const [entry, dir] of expected) {
		if (!seen.has(entry)) problems.push(`package.json: pi.extensions: missing ${entry} (from packages/${dir})`);
	}
}

// CORE in the install script: a set of package directories.
const expectedDirs = new Set(expected.values());
const coreMatch = readFileSync(INSTALL_SCRIPT, "utf8").match(/^CORE="([^"]*)"$/m);
const core = coreMatch ? coreMatch[1].split(/\s+/).filter(Boolean) : [];
if (core.length === 0) {
	problems.push(`${INSTALL_SCRIPT}: no CORE="..." line, or it is empty`);
} else {
	const coreSet = new Set(core);
	if (coreSet.size !== core.length) problems.push(`${INSTALL_SCRIPT}: CORE has a duplicate name`);
	for (const dir of coreSet) {
		if (!expectedDirs.has(dir)) problems.push(`${INSTALL_SCRIPT}: CORE: ${dir} is not an extension package`);
	}
	for (const dir of expectedDirs) {
		if (!coreSet.has(dir)) problems.push(`${INSTALL_SCRIPT}: CORE: missing ${dir}`);
	}
}

if (problems.length > 0) {
	for (const p of problems) console.error(p);
	console.error(
		`\n${problems.length} manifest problem(s). Every extension package must be in the root pi.extensions and in CORE.`,
	);
	process.exit(1);
}
console.log(`pi manifest: ${expected.size} extension entries, root list and CORE match.`);
