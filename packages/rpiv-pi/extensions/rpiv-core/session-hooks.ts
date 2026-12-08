/**
 * Session lifecycle wiring for rpiv-core.
 *
 * Each handler body is a named helper; pi.on(...) lines are pure wiring.
 * Handler order is deliberate — preserve it.
 */

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
	type BeforeAgentStartEvent,
	type ExtensionAPI,
	type ExtensionContext,
	getAgentDir,
	isToolCallEventType,
	type ToolCallEvent,
} from "@earendil-works/pi-coding-agent";
import {
	type CleanupResult,
	cleanupPerCwdAgents,
	type SyncResult,
	summarizeCleanupSkips,
	syncBundledAgents,
} from "./agents.js";
import { renderBanner } from "./banner.js";
import { MSG_TYPE_GIT_CONTEXT, MSG_TYPE_POST_COMPACT_CONTEXT } from "./constants.js";
import { isDebugFlagSet } from "./debug-flag.js";
import {
	clearGitContextCache,
	isGitMutatingCommand,
	refreshGitContextForInjection,
	resetInjectedMarker,
	takeGitContextIfChanged,
} from "./git-context.js";
import { clearInjectionState, handleToolCallGuidance, injectRootGuidance, takeRootGuidance } from "./guidance.js";
import { readLoadedSiblingSources } from "./loaded-siblings.js";
import { findMissingSiblings, type LoadedSiblingSources } from "./package-checks.js";
import { BUNDLED_SKILL_NAMES } from "./paths.js";
import { injectPipelinePointer, PIPELINE_POINTER } from "./pipeline-pointer.js";
import { getCapturedProjectTrust } from "./session-capture.js";
import { findShadowedSkills, formatShadowWarning } from "./skill-shadow.js";
import { isStaleCtxError } from "./utils.js";

/**
 * Module-local latch for the startup-maintenance block (per-cwd agent cleanup,
 * bundled-agent sync, and the banner). Pi fires `session_start` for every
 * session including programmatic spawns (batch ops), but this
 * work must run ONCE per process load, not per fire: the banner would otherwise
 * reprint on every child session, and `syncBundledAgents` targets the global
 * `~/.pi/agent/agents/` dir whose source can't change mid-process (upgrades need
 * a restart or `/reload`) — so re-running just recomputes identical hashes.
 * `/rpiv-update-agents` and `/reload` remain the explicit re-sync paths.
 *
 * Latches on first `session_start`; reset on `/reload` + restart. Test-resettable.
 */
let startupMaintenanceDone = false;

/**
 * Sessions whose compacted-away pipeline context must be restored on their next
 * real user turn. Keying by SessionManager identity prevents a detached child
 * compaction from arming the root launcher (or another concurrent child).
 */
let postCompactSessions = new WeakSet<object>();

/**
 * Sessions that already received their session-start injections (root guidance
 * + pipeline index). Pi fires `session_start` more than once for one live
 * session, and the injections it triggers are per-CONTEXT while the dedup Set
 * they reset is per-PROCESS — so a repeat fire re-sent the root file verbatim
 * (measured: 15.8 KB duplicated in one session, with no compaction between the
 * two deliveries). Keying by SessionManager identity keeps the genuinely fresh
 * contexts (a new session, a detached child, an in-place replacement after
 * compaction) injecting exactly as before and drops only the repeat.
 */
let sessionStartInjected = new WeakSet<object>();

/** Test reset — wired into test/setup.ts `beforeEach`. */
export function __resetSessionHooksAnnounced(): void {
	startupMaintenanceDone = false;
	postCompactSessions = new WeakSet<object>();
	sessionStartInjected = new WeakSet<object>();
}

const msgAgentsAdded = (n: number) => `Copied ${n} mono agent(s) to ~/.pi/agent/agents/`;
const msgAgentsHealed = (parts: string[]) => `Synced bundled agent(s): ${parts.join(", ")}.`;
const msgAgentsDrift = (parts: string[]) =>
	renderBanner("mono: bundled agents need attention", [
		...parts.map((p) => `• ${p}`),
		"",
		"Run /mono-update-agents to sync.",
	]);
const msgAgentsErrors = (n: number) => `Agent sync reported ${n} error(s). Run /mono-update-agents for details.`;
const msgMissingSiblings = (pkgs: string[]) =>
	renderBanner(`mono: ${pkgs.length} sibling extension${pkgs.length === 1 ? "" : "s"} missing`, [
		...pkgs.map((p) => `• ${p}`),
		"",
		"Run /mono-setup to install them.",
	]);

type UI = { notify: (msg: string, sev: "info" | "warning" | "error") => void };

// ---------------------------------------------------------------------------
// Git-context message builders
// ---------------------------------------------------------------------------

function buildGitContextMessage(pi: ExtensionAPI, content: string) {
	return { customType: MSG_TYPE_GIT_CONTEXT, content, display: isDebugFlagSet(pi) };
}

function buildPostCompactContextMessage(pi: ExtensionAPI, rootGuidance: string | null, gitContext: string | null) {
	const parts = [
		"[mono post-compaction context — reference material, NOT a task. Do not acknowledge this block. Answer the user's current request; when it says to continue, resume from the compaction summary and authoritative artifacts.]",
		PIPELINE_POINTER,
		rootGuidance,
		gitContext,
	].filter((part): part is string => part !== null);
	return {
		customType: MSG_TYPE_POST_COMPACT_CONTEXT,
		content: parts.join("\n\n---\n\n"),
		display: isDebugFlagSet(pi),
	};
}

function sendGitContextMessage(pi: ExtensionAPI, content: string) {
	pi.sendMessage(buildGitContextMessage(pi, content));
}

// ---------------------------------------------------------------------------
// Registration (pure wiring)
// ---------------------------------------------------------------------------

export function registerSessionHooks(pi: ExtensionAPI): void {
	pi.on("session_start", async (_event, ctx) => onSessionStart(_event, ctx, pi));
	pi.on("session_compact", async (_event, ctx) => onSessionCompact(_event, ctx));
	pi.on("session_shutdown", async (_event, ctx) => onSessionShutdown(ctx));
	pi.on("tool_call", async (event, ctx) => onToolCall(event, ctx, pi));
	pi.on("before_agent_start", async (event, ctx) => onBeforeAgentStart(event, ctx, pi));
}

// ---------------------------------------------------------------------------
// Named handlers
// ---------------------------------------------------------------------------

async function onSessionStart(
	_event: unknown,
	ctx: { cwd: string; hasUI: boolean; ui: UI; sessionManager: object },
	pi: ExtensionAPI,
): Promise<void> {
	// Root guidance + pipeline index are per-CONTEXT; the dedup Set they reset is
	// per-PROCESS. Re-injecting for a session that already holds this context
	// duplicates the root file verbatim, so skip the repeat — but still inject
	// when the session was compacted (its context is gone) or is a fresh
	// identity (new session, detached child, in-place replacement).
	const pendingPostCompact = postCompactSessions.has(ctx.sessionManager);
	postCompactSessions.delete(ctx.sessionManager);
	if (pendingPostCompact || !sessionStartInjected.has(ctx.sessionManager)) {
		sessionStartInjected.add(ctx.sessionManager);
		resetInjectionState();
		injectRootGuidance(ctx.cwd, pi);
		injectPipelinePointer(pi);
	}
	await injectGitContext(pi, (msg) => sendGitContextMessage(pi, msg));

	// Startup maintenance below runs once per process load — see the
	// `startupMaintenanceDone` doc-block.
	if (startupMaintenanceDone) return;
	startupMaintenanceDone = true;

	// One loaded-siblings snapshot for the whole maintenance pass (#216): every
	// extension has registered by session_start, and cleanup, sync and the banner
	// must agree on which siblings are present.
	const loaded = readLoadedSiblingSources(pi);
	const cleanup = cleanupPerCwdAgents(ctx.cwd, loaded);
	const agents = syncBundledAgents(false, loaded);
	// Banner only when a UI is bound; the filesystem work above runs regardless,
	// so a headless first session still installs agents.
	if (ctx.hasUI) {
		notifyCleanup(ctx.ui, cleanup);
		notifyAgentSyncDrift(ctx.ui, agents);
		warnMissingSiblings(ctx.ui, loaded);
		warnShadowedSkills(ctx.ui, ctx.cwd);
	}
}

async function onSessionCompact(_event: unknown, ctx: { sessionManager: object }): Promise<void> {
	resetInjectionState();
	clearGitContextCache();
	resetInjectedMarker();
	// NEVER call pi.sendMessage here. Auto-compaction runs before overflow retry
	// settles, so injected messages become steering queue items. With Pi's default
	// one-at-a-time delivery each item can consume its own assistant turn and
	// displace the interrupted task. Mark this exact session instead; its next
	// user-authored turn receives one merged context block from before_agent_start.
	// Overflow retry itself proceeds from the compaction summary with no synthetic
	// last message competing for the model's attention.
	//
	// Auto-compaction can also race session disposal. In that path ctx is a stale
	// proxy and the replacement session's session_start performs normal injection,
	// so swallowing only the canonical stale error remains correct.
	try {
		postCompactSessions.add(ctx.sessionManager);
	} catch (e) {
		if (!isStaleCtxError(e)) throw e;
	}
}

async function onSessionShutdown(ctx: { sessionManager?: object }): Promise<void> {
	resetInjectionState();
	clearGitContextCache();
	resetInjectedMarker();
	// The latch must not outlive the dedup Set it guards. `resetInjectionState()`
	// empties that Set, so leaving this session's identity marked would make a
	// later `session_start` for the SAME session skip root guidance + the pipeline
	// pointer while the Set they are deduped against is already empty — silently
	// losing both. Delete just this identity: a concurrent session's latch stands.
	if (ctx?.sessionManager) sessionStartInjected.delete(ctx.sessionManager);
}

// Runs unconditionally — per-tool-call guidance injection and git-context
// cache invalidation are per-event concerns, not user-facing announcements.
// The guidance injector runs once per tool call so each stage sees the
// right surface; a bash command mid-stage must dirty the git cache for
// the next stage's `before_agent_start` git-context read.
async function onToolCall(event: ToolCallEvent, ctx: ExtensionContext, pi: ExtensionAPI): Promise<void> {
	handleToolCallGuidance(event, ctx, pi);
	if (isToolCallEventType("bash", event) && isGitMutatingCommand(event.input.command)) {
		clearGitContextCache();
	}
}

// Runs every fire — the git-context injection is keyed off
// `takeGitContextIfChanged` which is its own dedup layer.
async function onBeforeAgentStart(
	_event: BeforeAgentStartEvent,
	ctx: ExtensionContext,
	pi: ExtensionAPI,
): Promise<
	| { message: ReturnType<typeof buildGitContextMessage> }
	| { message: ReturnType<typeof buildPostCompactContextMessage> }
	| undefined
> {
	if (postCompactSessions.has(ctx.sessionManager)) {
		postCompactSessions.delete(ctx.sessionManager);
		const rootGuidance = takeRootGuidance(ctx.cwd, "restored on the first user turn after compaction", true);
		const gitContext = await refreshGitContextForInjection(pi);
		return { message: buildPostCompactContextMessage(pi, rootGuidance, gitContext) };
	}

	const content = await takeGitContextIfChanged(pi);
	if (!content) return undefined;
	return { message: buildGitContextMessage(pi, content) };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function resetInjectionState(): void {
	clearInjectionState();
}

async function injectGitContext(pi: ExtensionAPI, send: (msg: string) => void): Promise<void> {
	const msg = await takeGitContextIfChanged(pi);
	if (msg) send(msg);
}

function notifyAgentSyncDrift(ui: UI, result: SyncResult): void {
	if (result.added.length > 0) {
		ui.notify(msgAgentsAdded(result.added.length), "info");
	}
	// Self-healing events on session_start: smart-gate auto-updates and auto-removes.
	// Surface these explicitly so the user knows local files were touched.
	const healed: string[] = [];
	if (result.updated.length > 0) healed.push(`${result.updated.length} updated`);
	if (result.removed.length > 0) healed.push(`${result.removed.length} removed`);
	if (healed.length > 0) {
		ui.notify(msgAgentsHealed(healed), "info");
	}
	const drift: string[] = [];
	if (result.pendingUpdate.length > 0) drift.push(`${result.pendingUpdate.length} outdated`);
	if (result.pendingRemove.length > 0) drift.push(`${result.pendingRemove.length} removed from bundle`);
	if (drift.length > 0) {
		ui.notify(`\n${msgAgentsDrift(drift)}`, "info");
	}
	if (result.errors.length > 0) {
		ui.notify(msgAgentsErrors(result.errors.length), "warning");
	}
}

function notifyCleanup(ui: UI, result: CleanupResult): void {
	if (result.cleanedUp.length > 0) {
		ui.notify(`Cleaned up ${result.cleanedUp.length} per-project agent directory (migrated to global)`, "info");
	}
	if (result.skipped.length > 0) {
		ui.notify(
			`Preserved ${result.skipped.length} per-project agent directory (${summarizeCleanupSkips(result.skipped)})`,
			"info",
		);
	}
	if (result.errors.length > 0) {
		ui.notify(`Agent cleanup reported ${result.errors.length} error(s)`, "warning");
	}
}

/**
 * Every directory Pi reads ahead of the installed package, in dispatch order.
 *
 * `.agents/skills` (cwd up to the repo root, then `~/.agents/skills`) is
 * enumerated by `agentsSkillDirs` below, so the warning and Pi's dispatch
 * enumeration cannot disagree about which tree holds a skill. The other two
 * are Pi's defaults, read by `loadSkills`: the project `.pi/skills` only on a
 * trusted project — Pi will not dispatch from it otherwise, and a warning about
 * a copy that cannot run is noise.
 */
function shadowSearchDirs(cwd: string): string[] {
	const trusted = getCapturedProjectTrust() === true;
	const dirs = [...agentsSkillDirs(cwd, trusted)];
	if (trusted) dirs.push(join(cwd, ".pi", "skills"));
	dirs.push(join(getAgentDir(), "skills"));
	return dirs;
}

/** Walk up from `start` to the git repo root, or to the filesystem root. */
function findGitRepoRoot(start: string): string | null {
	let dir = resolve(start);
	for (;;) {
		if (existsSync(join(dir, ".git"))) return dir;
		const parent = dirname(dir);
		if (parent === dir) return null;
		dir = parent;
	}
}

/**
 * Every `.agents/skills` directory Pi reads, nearest first, ending with the
 * always-on user one (`~/.agents/skills`).
 *
 * Pi's resource loader enumerates these for DISPATCH — it walks cwd up to the
 * git repo root — while the `loadSkills` helper reads only `<agentDir>/skills`
 * and `<cwd>/.pi/skills`. Enumerating the same tree is what lets the shadow
 * warning name a copy Pi would actually run.
 *
 * `~/.agents/skills` is the one entry Pi treats as an always-trusted USER
 * resource, so it survives an untrusted project and the project directories do
 * not: Pi only dispatches from them when the project is trusted, and a warning
 * about a copy that cannot run is noise.
 */
function agentsSkillDirs(cwd: string, trustedProject: boolean): string[] {
	const userDir = resolve(homedir(), ".agents", "skills");
	if (!trustedProject) return [userDir];
	const start = resolve(cwd);
	const root = findGitRepoRoot(start);
	const dirs: string[] = [];
	let dir = start;
	for (;;) {
		const candidate = join(dir, ".agents", "skills");
		if (resolve(candidate) !== userDir) dirs.push(candidate);
		if (root !== null && dir === root) break;
		const parent = dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	dirs.push(userDir);
	return dirs;
}

/**
 * Announce bundled skills that resolve to a copy outside this package.
 *
 * The precedence chain lets a same-named copy win silently, so the bundled body
 * a person expects never runs. Frontmatter is never read here: the warning is
 * about which copy Pi dispatches, not about what any copy declares.
 */
function warnShadowedSkills(ui: UI, cwd: string): void {
	const shadowed = findShadowedSkills(BUNDLED_SKILL_NAMES, shadowSearchDirs(cwd));
	if (shadowed.length === 0) return;
	ui.notify(`\n${formatShadowWarning(shadowed)}`, "warning");
}

function warnMissingSiblings(ui: UI, loaded: LoadedSiblingSources): void {
	const missing = findMissingSiblings(loaded);
	if (missing.length === 0) return;
	// Leading newline so Pi's "Warning: " severity prefix sits on its own
	// line; every box row then gets Pi's 1-space continuation indent
	// uniformly and the border stays aligned.
	ui.notify(`\n${msgMissingSiblings(missing.map((m) => m.pkg.replace(/^npm:/, "")))}`, "warning");
}
