/**
 * Presence: the foreground session reports itself on the desk — role, and
 * working, idle or waiting — so `/desk` and the other sessions' footers can say
 * who is who, and it puts the same facts in the terminal title:
 *
 *   pi:api · working
 *   pi:front · idle · ! 2 to decide · last · 2m ago
 *
 * The role is, in order: `/desk role <name>`, `$PI_DESK_ROLE`, the Pi session
 * name, the working directory's name. When another live session already has
 * that role, this one gets a suffix (`api-2`), so each live role names one
 * session. `waiting` means an `ask_user_question` dialog is open in the session.
 * A session is `new` until its first turn ends: it does not wait for the user yet.
 */

import { basename } from "node:path";
import { type DeskStore, ROLE_PATTERN, SESSION_STALE_MS, type SessionStatus } from "@hs1n/mono-desk-store";

/** Write a heartbeat at most this often; the store's `SESSION_STALE_MS` is several of these. */
export const HEARTBEAT_MS = 10_000;
/** Pi resets the title on some session events; set ours again at least this often. */
export const TITLE_REFRESH_MS = 30_000;

export interface PresenceInput {
	sessionId: string;
	sessionName?: string;
	cwd: string;
	env: NodeJS.ProcessEnv;
	/** Timestamp of the last user or assistant message, restored from the branch. */
	lastMessageAt?: number;
	/**
	 * The branch already holds an assistant message (a resume or `/reload`): a
	 * turn has ended, so the session starts `idle` and waits for the user, not `new`.
	 */
	hadTurn?: boolean;
	/** `ctx.ui.setTitle`, when there is a UI. */
	setTitle?: (title: string) => void;
	/** `ctx.ui.notify`, when there is a UI: says once that the role took a suffix. */
	notify?: (text: string) => void;
}

interface Presence {
	sessionId: string;
	/** The role this session asked for, before a suffix. */
	baseRole: string;
	/** The role on the desk: `baseRole`, or with a suffix when another live session has it. */
	role: string;
	status: SessionStatus;
	cwd: string;
	setTitle?: (title: string) => void;
	notify?: (text: string) => void;
	registered: boolean;
	lastBeat: number;
	lastTitle?: string;
	titleAt: number;
	/** This session's open decisions. */
	toDecide: number;
	/** Timestamp of the last user or assistant message; no suffix when undefined. */
	lastMessageAt?: number;
	/** Tool call ids of the question dialogs open now. */
	questions: Set<string>;
}

let presence: Presence | undefined;
/**
 * A role set with `/desk role`, kept for the process. It lives on globalThis,
 * not in this module: `/reload` evaluates the module again, and the role
 * would fall back to the directory name.
 */
const ROLE_KEY = Symbol.for("mono-desk.chosenRole");
const roleSlot = globalThis as unknown as { [ROLE_KEY]?: string };
/** Roles with a suffix this process was told of, on globalThis too: `/reload` and resume do not repeat it. */
const TOLD_KEY = Symbol.for("mono-desk.toldSuffix");
const toldSlot = globalThis as unknown as { [TOLD_KEY]?: Set<string> };

function toldRoles(): Set<string> {
	toldSlot[TOLD_KEY] ??= new Set();
	return toldSlot[TOLD_KEY];
}

/** The tool whose dialog makes a session `waiting`. A name only: no import from that package. */
export const QUESTION_TOOL_NAME = "ask_user_question";

/** `raw` as a valid role: other characters become `-`, at most 32, `pi` when nothing is left. */
export function normalizeRole(raw: string): string {
	const value = raw
		.trim()
		.replace(/[^A-Za-z0-9._-]+/g, "-")
		.replace(/^[^A-Za-z0-9]+/, "")
		.slice(0, 32)
		.replace(/[._-]+$/, "");
	return ROLE_PATTERN.test(value) ? value : "pi";
}

export function resolveRole(input: Pick<PresenceInput, "sessionName" | "cwd" | "env">): string {
	// An empty value counts as unset, at every step.
	const raw = [roleSlot[ROLE_KEY], input.env.PI_DESK_ROLE, input.sessionName, basename(input.cwd)].find((v) =>
		v?.trim(),
	);
	return normalizeRole(raw ?? "");
}

/** English relative time: `just now`, `12m ago`, `2h ago`, `3d ago`. */
export function formatRelative(elapsedMs: number): string {
	const seconds = Math.floor(Math.max(0, elapsedMs) / 1000);
	if (seconds < 60) return "just now";
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m ago`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours}h ago`;
	return `${Math.floor(hours / 24)}d ago`;
}

/**
 * The terminal title for a session state. Only role, status, a count and the last
 * message age: no desk text. `new` shows as `idle`: for the user at this terminal,
 * the session waits for input.
 */
export function formatTitle(
	role: string,
	status: SessionStatus,
	toDecide: number,
	lastMessageAt?: number,
	now = Date.now(),
): string {
	const shown = status === "new" ? "idle" : status;
	const base = `pi:${role} · ${shown}${toDecide > 0 ? ` · ! ${toDecide} to decide` : ""}`;
	return lastMessageAt === undefined ? base : `${base} · last · ${formatRelative(now - lastMessageAt)}`;
}

/**
 * `base`, or `base-2`, `base-3`, … when another live session has that role.
 * Roles compare case-insensitively, as workstream names do, so `/desk wrap`
 * does not make two sessions write one workstream.
 */
export function uniqueRole(desk: DeskStore, base: string, sessionId: string): string {
	const taken = new Set(
		desk
			.listSessions()
			.filter((s) => s.id !== sessionId)
			.map((s) => s.role.toLowerCase()),
	);
	if (!taken.has(base.toLowerCase())) return base;
	for (let n = 2; ; n++) {
		const suffix = `-${n}`;
		const role = `${base.slice(0, 32 - suffix.length)}${suffix}`;
		if (!taken.has(role.toLowerCase())) return role;
	}
}

export function currentPresence(): Readonly<Pick<Presence, "sessionId" | "role" | "status">> | undefined {
	return presence;
}

/** Begin presence for the foreground session. Nothing is written until the first `presenceTick`. */
export function startPresence(input: PresenceInput): void {
	const role = resolveRole(input);
	presence = {
		sessionId: input.sessionId,
		baseRole: role,
		role,
		status: input.hadTurn ? "idle" : "new",
		cwd: input.cwd,
		lastMessageAt: input.lastMessageAt,
		setTitle: input.setTitle,
		notify: input.notify,
		registered: false,
		lastBeat: 0,
		titleAt: 0,
		toDecide: 0,
		questions: new Set(),
	};
}

function refreshTitle(p: Presence, now: number, force: boolean): void {
	if (!p.setTitle) return;
	const title = formatTitle(p.role, p.status, p.toDecide, p.lastMessageAt, now);
	if (!force && title === p.lastTitle && now - p.titleAt < TITLE_REFRESH_MS) return;
	p.setTitle(title);
	p.lastTitle = title;
	p.titleAt = now;
}

/**
 * Write this session's row. After a gap (a long sleep), the role is kept only if
 * no live session took it meanwhile; else it is chosen again from `baseRole`.
 */
function register(p: Presence, desk: DeskStore): void {
	if (uniqueRole(desk, p.role, p.sessionId) !== p.role) p.role = uniqueRole(desk, p.baseRole, p.sessionId);
	// Two sessions in one folder read as `e2e` and `e2e-2`: say which this is, and how to name it.
	if (p.role !== p.baseRole && !toldRoles().has(p.role.toLowerCase())) {
		// The other's role as it holds it: roles compare case-insensitively.
		const base = p.baseRole.toLowerCase();
		const other = desk.listSessions().find((s) => s.id !== p.sessionId && s.role.toLowerCase() === base)?.role;
		p.notify?.(
			`This session is "${p.role}" on the desk: another one is "${other ?? p.baseRole}". Name it with /desk role <name>.`,
		);
		// Told only once it was said: a failed read above tries again at the next register.
		toldRoles().add(p.role.toLowerCase());
	}
	desk.registerSession({
		id: p.sessionId,
		role: p.role,
		status: p.status,
		cwd: p.cwd,
		pid: process.pid,
	});
	p.registered = true;
}

/**
 * One tick: register or heartbeat, recount this session's open decisions, and
 * keep the title current. `toDecide` is the open-decision count for this session.
 */
export function presenceTick(desk: DeskStore, toDecide: number): void {
	const p = presence;
	if (!p) return;
	const now = desk.now().getTime();
	if (!p.registered) {
		register(p, desk);
		p.lastBeat = now;
	} else if (now - p.lastBeat >= HEARTBEAT_MS) {
		report(p, desk, now, {});
	}
	p.toDecide = toDecide;
	refreshTitle(p, now, false);
}

/**
 * Set working / idle now (agent_start / agent_end). `idle` also forgets the
 * open question dialogs: the turn is over, so none can still be open.
 */
export function setPresenceStatus(desk: DeskStore | undefined, status: SessionStatus): void {
	const p = presence;
	if (p && status === "idle") p.questions.clear();
	applyStatus(desk, status);
}

/** Note that the question dialog of tool call `toolCallId` opened or closed. Call `syncQuestionStatus` next. */
export function noteQuestion(toolCallId: string, open: boolean): void {
	const p = presence;
	if (!p) return;
	if (open) p.questions.add(toolCallId);
	else p.questions.delete(toolCallId);
}

/** Update the last user or assistant message time and refresh the title at once. */
export function notePresenceMessage(lastMessageAt: number | undefined): void {
	const p = presence;
	if (!p) return;
	p.lastMessageAt = lastMessageAt;
	refreshTitle(p, Date.now(), true);
}

/** `waiting` while a question dialog is open; back to `working` when the last one closes. */
export function syncQuestionStatus(desk: DeskStore | undefined): void {
	const p = presence;
	if (!p) return;
	if (p.questions.size > 0) applyStatus(desk, "waiting");
	else if (p.status === "waiting") applyStatus(desk, "working");
}

/**
 * Heartbeat with `patch`. When this session was stale for more than
 * `SESSION_STALE_MS`, another session may have taken its role, so register again.
 */
function report(p: Presence, desk: DeskStore, now: number, patch: { status?: SessionStatus }): void {
	if (now - p.lastBeat > SESSION_STALE_MS) register(p, desk);
	else {
		try {
			desk.updateSession(p.sessionId, patch);
		} catch {
			// The row was pruned (a long sleep): report again.
			register(p, desk);
		}
	}
	p.lastBeat = now;
}

function applyStatus(desk: DeskStore | undefined, status: SessionStatus): void {
	const p = presence;
	if (!p || p.status === status) return;
	p.status = status;
	if (desk && p.registered) {
		try {
			report(p, desk, desk.now().getTime(), { status });
		} catch {
			p.registered = false;
		}
	}
	refreshTitle(p, Date.now(), true);
}

/**
 * `/desk role <name>`: rename this session's role. Returns the role it got:
 * normalized, and with a suffix when another live session has it.
 */
export function setPresenceRole(desk: DeskStore | undefined, raw: string): string {
	const base = normalizeRole(raw);
	roleSlot[ROLE_KEY] = base;
	const p = presence;
	if (!p) return base;
	p.baseRole = base;
	p.role = base;
	if (desk && p.registered) {
		try {
			p.role = uniqueRole(desk, base, p.sessionId);
			desk.updateSession(p.sessionId, { role: p.role });
			// The command says it already: a later register does not say it again.
			if (p.role !== base) toldRoles().add(p.role.toLowerCase());
		} catch {
			p.registered = false;
		}
	}
	refreshTitle(p, Date.now(), true);
	return p.role;
}

/** End presence: drop this session from the desk. */
export function stopPresence(desk: DeskStore | undefined): void {
	const p = presence;
	presence = undefined;
	if (p?.registered && desk) {
		try {
			desk.removeSession(p.sessionId);
		} catch {
			// It goes stale after SESSION_STALE_MS anyway.
		}
	}
}

/** Test hook. */
export function __resetPresence(): void {
	presence = undefined;
	delete roleSlot[ROLE_KEY];
	delete toldSlot[TOLD_KEY];
}
