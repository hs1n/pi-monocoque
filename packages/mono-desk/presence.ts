/**
 * Presence: the foreground session reports itself on the desk — role, working
 * or idle, its tmux pane — so `desk jump` and triage can say who is who and
 * jump there, and it puts the same facts in the terminal title, which tmux
 * shows as the pane title:
 *
 *   pi:api · working
 *   pi:front · idle · ! 2 to decide
 *
 * The role is, in order: `/desk role <name>`, `$PI_DESK_ROLE`, the Pi session
 * name, the working directory's name.
 */

import { basename } from "node:path";
import { type DeskStore, ROLE_PATTERN, type SessionStatus } from "@hs1n/mono-desk-store";

/** Write a heartbeat at most this often; the store's `SESSION_STALE_MS` is several of these. */
export const HEARTBEAT_MS = 10_000;
/** Pi resets the title on some session events; set ours again at least this often. */
export const TITLE_REFRESH_MS = 30_000;

export interface PresenceInput {
	sessionId: string;
	sessionName?: string;
	cwd: string;
	env: NodeJS.ProcessEnv;
	/** `ctx.ui.setTitle`, when there is a UI. */
	setTitle?: (title: string) => void;
}

interface Presence {
	sessionId: string;
	role: string;
	status: SessionStatus;
	cwd: string;
	pane?: string;
	setTitle?: (title: string) => void;
	registered: boolean;
	lastBeat: number;
	lastTitle?: string;
	titleAt: number;
	waiting: number;
}

let presence: Presence | undefined;
/** A role set with `/desk role`; kept for the process, so it survives `/new`. */
let chosenRole: string | undefined;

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
	const raw = [chosenRole, input.env.PI_DESK_ROLE, input.sessionName, basename(input.cwd)].find((v) => v?.trim());
	return normalizeRole(raw ?? "");
}

/** The terminal / pane title for a session state. Only role, status and a number: no desk text. */
export function formatTitle(role: string, status: SessionStatus, waiting: number): string {
	return `pi:${role} · ${status}${waiting > 0 ? ` · ! ${waiting} to decide` : ""}`;
}

export function currentPresence(): Readonly<Pick<Presence, "sessionId" | "role" | "status" | "pane">> | undefined {
	return presence;
}

/** Begin presence for the foreground session. Nothing is written until the first `presenceTick`. */
export function startPresence(input: PresenceInput): void {
	const pane = input.env.TMUX_PANE?.trim();
	presence = {
		sessionId: input.sessionId,
		role: resolveRole(input),
		status: "idle",
		cwd: input.cwd,
		pane: pane && /^%\d{1,6}$/.test(pane) ? pane : undefined,
		setTitle: input.setTitle,
		registered: false,
		lastBeat: 0,
		titleAt: 0,
		waiting: 0,
	};
}

function refreshTitle(p: Presence, now: number, force: boolean): void {
	if (!p.setTitle) return;
	const title = formatTitle(p.role, p.status, p.waiting);
	if (!force && title === p.lastTitle && now - p.titleAt < TITLE_REFRESH_MS) return;
	p.setTitle(title);
	p.lastTitle = title;
	p.titleAt = now;
}

function register(p: Presence, desk: DeskStore): void {
	desk.registerSession({
		id: p.sessionId,
		role: p.role,
		status: p.status,
		cwd: p.cwd,
		pane: p.pane,
		pid: process.pid,
	});
	p.registered = true;
}

/**
 * One tick: register or heartbeat, recount this session's open decisions, and
 * keep the title current. `waiting` is the open-decision count for this session.
 */
export function presenceTick(desk: DeskStore, waiting: number): void {
	const p = presence;
	if (!p) return;
	const now = desk.now().getTime();
	if (!p.registered) {
		register(p, desk);
		p.lastBeat = now;
	} else if (now - p.lastBeat >= HEARTBEAT_MS) {
		try {
			desk.updateSession(p.sessionId, {});
		} catch {
			// The row was pruned (a long sleep): report again.
			register(p, desk);
		}
		p.lastBeat = now;
	}
	p.waiting = waiting;
	refreshTitle(p, now, false);
}

/** Set working / idle now (agent_start / agent_end). */
export function setPresenceStatus(desk: DeskStore | undefined, status: SessionStatus): void {
	const p = presence;
	if (!p || p.status === status) return;
	p.status = status;
	if (desk && p.registered) {
		try {
			desk.updateSession(p.sessionId, { status });
			p.lastBeat = desk.now().getTime();
		} catch {
			p.registered = false;
		}
	}
	refreshTitle(p, Date.now(), true);
}

/** `/desk role <name>`: rename this session's role; returns the normalized name. */
export function setPresenceRole(desk: DeskStore | undefined, raw: string): string {
	const role = normalizeRole(raw);
	chosenRole = role;
	const p = presence;
	if (!p) return role;
	p.role = role;
	if (desk && p.registered) {
		try {
			desk.updateSession(p.sessionId, { role });
		} catch {
			p.registered = false;
		}
	}
	refreshTitle(p, Date.now(), true);
	return role;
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
	chosenRole = undefined;
}
