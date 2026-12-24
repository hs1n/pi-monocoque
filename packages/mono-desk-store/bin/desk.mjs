#!/usr/bin/env node
// Runs cli.ts straight from source, with no build step and no dependency.
// Node 22.18+ strips TypeScript types itself; the repo's sources import
// siblings as "./x.js", so a relative ".js" that does not exist is retried as
// ".ts". Node's one-time type-stripping ExperimentalWarning is dropped, so it
// does not land in a tmux popup; every other warning passes through.
import { registerHooks } from "node:module";

const emitWarning = process.emitWarning;
process.emitWarning = (warning, ...rest) => {
	const text = warning instanceof Error ? warning.message : String(warning);
	if (/type stripping/i.test(text)) return;
	emitWarning.call(process, warning, ...rest);
};

registerHooks({
	resolve(specifier, context, nextResolve) {
		try {
			return nextResolve(specifier, context);
		} catch (error) {
			if (/^\.\.?\//.test(specifier) && specifier.endsWith(".js")) {
				return nextResolve(`${specifier.slice(0, -3)}.ts`, context);
			}
			throw error;
		}
	},
});

const { main } = await import("../cli.ts");
process.exitCode = await main(process.argv.slice(2));
