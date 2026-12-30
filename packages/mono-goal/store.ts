/**
 * store — mono-goal's own connection to the desk file (`@hs1n/mono-desk-store`).
 * It does not share `mono-desk`'s connection: mono-goal does not import that extension.
 */

import { type DeskStore, openDesk } from "@hs1n/mono-desk-store";

let storePromise: Promise<DeskStore> | undefined;
let storePath: string | undefined;

/** The goal store, opened on first use. A failed open is retried next time. */
export function goalStore(): Promise<DeskStore> {
	storePromise ??= openDesk(storePath === undefined ? {} : { path: storePath }).catch((e: unknown) => {
		storePromise = undefined;
		throw e;
	});
	return storePromise;
}

/** Close the connection; the next `goalStore()` opens a fresh one. */
export async function closeGoalStore(): Promise<void> {
	const pending = storePromise;
	storePromise = undefined;
	if (pending) (await pending.catch(() => undefined))?.close();
}

/** Test hook: close the connection and use `path` for the next one. */
export async function __resetGoalStore(path?: string): Promise<void> {
	await closeGoalStore();
	storePath = path;
}
