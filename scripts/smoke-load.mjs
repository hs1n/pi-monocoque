// smoke-load.mjs — load probe for each root extension entry, without Pi.
//
//   npm run smoke:load
//
// Reads the root `pi.extensions` list. Imports each entry through jiti, the
// TypeScript loader that Pi itself uses, and checks that the default export
// is a function. It does not start Pi and does not call the function, so it
// needs no key and no network.
//
// WHY
//   `tsc` checks types, and Vitest loads only the modules a test imports.
//   Some failures show only when Pi loads an entry module: a bad import path,
//   a throw at the top level, or a missing default export. This probe finds
//   them first.
//
// THE ONE EXCEPTION TO "NODE BUILT-INS ONLY"
//   `jiti` is not a root dependency. It comes through
//   `@earendil-works/pi-coding-agent`, as for `eval:goal-judge`. This file is a
//   smoke probe, not a guard, so it may import it.
//
// HOME is set to a new temp directory before any import, and the config
// directory overrides are removed. Thus no module can read or write the real
// user config at load time.
//
// Exit 0 = each entry loads and default-exports a function; exit 1 otherwise.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createJiti } from "jiti";

const entries = JSON.parse(readFileSync("package.json", "utf8")).pi?.extensions ?? [];
if (entries.length === 0) {
	console.error("package.json: pi.extensions is empty or missing");
	process.exit(1);
}

const home = mkdtempSync(resolve(tmpdir(), "smoke-load-home-"));
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.PI_OFFLINE = "1";
delete process.env.XDG_CONFIG_HOME;
delete process.env.PI_CODING_AGENT_DIR;

const jiti = createJiti(import.meta.url);
let failed = 0;
for (const entry of entries) {
	try {
		const mod = await jiti.import(resolve(entry));
		const kind = typeof mod?.default;
		if (kind !== "function") {
			failed++;
			console.log(`FAIL  ${entry}: default export is ${kind}, not a function`);
		} else {
			console.log(`PASS  ${entry}`);
		}
	} catch (error) {
		failed++;
		console.log(`FAIL  ${entry}: ${error instanceof Error ? error.message : String(error)}`);
	}
}

rmSync(home, { recursive: true, force: true });
console.log(`\n${entries.length - failed}/${entries.length} extension entries load`);
// Exit explicitly: a module may leave a timer or a handle open.
process.exit(failed === 0 ? 0 : 1);
