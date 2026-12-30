/**
 * state-note — one hidden message after a compaction or a tree jump.
 *
 * The summary model can drop the state of a sibling: the goal, the loop, the
 * open desk decisions, the rule that web text is data. Each sibling gives a
 * section with `stateNote(pi).provide(source, build)`. The next run gets all
 * due sections in one hidden message, in a fixed order, under one cap.
 *
 * Pi 1.8.0 gives each extension its own copy of this module, so all state is
 * in one `globalThis` slot, apart from the slot of the scheduler. Pi makes a new
 * `before_agent_start` event object for each handler, but one `ctx` object for
 * each emission. Thus the first registrant whose handler sees a new `ctx` takes
 * the run and builds the note. The other registrants of that emission send
 * nothing.
 *
 * The note adds only `session_compact`, `session_tree` and `before_agent_start`
 * hooks. A registrant binds its providers to the session at each of them. Each
 * package calls `start` and `end` from its own `session_start` and
 * `session_shutdown` handlers, so a section that is due at a start is due before
 * the first run, and a slot does not outlive its session.
 */

import type { BeforeAgentStartEvent, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

/** The sources of the note, in the order of their sections. */
export type StateNoteSource = "goal" | "loop" | "desk" | "web";

export const STATE_NOTE_ORDER: readonly StateNoteSource[] = ["goal", "loop", "desk", "web"];

/** The one custom type of the note. Hidden: `display` is false. */
export const STATE_NOTE_MESSAGE_TYPE = "mono-state-note";

/** The longest note, header and markers included, in code points. */
export const STATE_NOTE_LIMIT = 2400;

export const STATE_NOTE_HEADER =
	"Session state, put back after the context was compacted or moved. Each section below comes from one extension.";

/** The text in place of the middle of a section that is too long. */
export const STATE_NOTE_CUT_MARKER = "\n[... cut to fit the note ...]\n";

/**
 * A build result that keeps the section due: the state cannot be read now, or
 * this run is not the right one. The next run asks again. `Symbol.for`, so all
 * copies of this module see one value.
 */
export const KEEP_DUE: unique symbol = Symbol.for("mono-turn-kit.state-note.keep-due") as never;

/** A section text, `undefined` (nothing to say; the section is no longer due) or `KEEP_DUE`. */
export type StateNoteBuild = (
	ctx: ExtensionContext,
	event: BeforeAgentStartEvent,
) => string | undefined | typeof KEEP_DUE | Promise<string | undefined | typeof KEEP_DUE>;

export interface StateNoteOptions {
	/**
	 * The section is due when this registrant first sees a session: a start, a resume or a reload,
	 * which have no compaction event.
	 */
	dueAtStart?: boolean;
}

export interface StateNote {
	/** Give the section of `source`. Call it before the package's own `before_agent_start` handler. */
	provide(source: StateNoteSource, build: StateNoteBuild, options?: StateNoteOptions): void;
	/**
	 * A session starts: bind the providers of this registrant, drop their due sections, then make
	 * the `dueAtStart` ones due. Call it first in the package's own `session_start` handler.
	 */
	start(ctx: ExtensionContext): void;
	/** A session ends: drop its slot, so no old build runs later. Call it in `session_shutdown`. */
	end(ctx: ExtensionContext): void;
}

export interface StateNoteDetails {
	sections: StateNoteSource[];
}

const STATE_KEY = Symbol.for("mono-turn-kit.state-note.v1");
const STATE_VERSION = 1;

interface Provider {
	source: StateNoteSource;
	build: StateNoteBuild;
	dueAtStart: boolean;
}

interface Claim {
	ctx: object;
	/** The registrants that saw this emission. */
	seen: WeakSet<object>;
}

interface NoteSlot {
	providers: Map<StateNoteSource, StateNoteBuild>;
	/** The registrants bound to this session. A reload makes new ones. */
	bound: WeakSet<object>;
	due: Set<StateNoteSource>;
	claim?: Claim;
}

interface NoteState {
	version: number;
	sessions: Map<string, NoteSlot>;
	/** The providers of each registrant `pi` object. */
	registrants: WeakMap<object, Provider[]>;
}

function state(): NoteState {
	const g = globalThis as Record<symbol, unknown>;
	const existing = g[STATE_KEY] as NoteState | undefined;
	if (existing && existing.version === STATE_VERSION) return existing;
	const fresh: NoteState = { version: STATE_VERSION, sessions: new Map(), registrants: new WeakMap() };
	g[STATE_KEY] = fresh;
	return fresh;
}

function sessionId(ctx: ExtensionContext): string | undefined {
	try {
		return ctx.sessionManager.getSessionId() ?? undefined;
	} catch {
		return undefined;
	}
}

/** The slot of the session of `ctx`, with the providers of `pi` bound to it. */
function bind(pi: ExtensionAPI, ctx: ExtensionContext): NoteSlot | undefined {
	const id = sessionId(ctx);
	if (id === undefined) return undefined;
	const s = state();
	let slot = s.sessions.get(id);
	if (!slot) {
		slot = { providers: new Map(), bound: new WeakSet(), due: new Set() };
		s.sessions.set(id, slot);
	}
	const first = !slot.bound.has(pi);
	slot.bound.add(pi);
	for (const provider of s.registrants.get(pi) ?? []) {
		slot.providers.set(provider.source, provider.build);
		if (first && provider.dueAtStart) slot.due.add(provider.source);
	}
	return slot;
}

function codePoints(text: string): string[] {
	return Array.from(text);
}

/** `text` cut to `limit` code points: the start and the end stay, the middle goes. */
function cutMiddle(text: string, limit: number): string {
	const chars = codePoints(text);
	if (chars.length <= limit) return text;
	const marker = codePoints(STATE_NOTE_CUT_MARKER);
	const room = limit - marker.length;
	if (room <= 0) return chars.slice(0, Math.max(0, limit)).join("");
	const head = Math.ceil(room / 2);
	const tail = room - head;
	return [...chars.slice(0, head), ...marker, ...(tail > 0 ? chars.slice(chars.length - tail) : [])].join("");
}

/** The note text: the header and the labelled sections, at most `STATE_NOTE_LIMIT` code points. */
export function formatStateNote(sections: ReadonlyArray<{ source: StateNoteSource; text: string }>): string {
	const sep = "\n\n";
	const labels = sections.map((section) => `[${section.source}]\n`);
	const fixed =
		codePoints(STATE_NOTE_HEADER).length +
		sections.length * sep.length +
		labels.reduce((sum, label) => sum + codePoints(label).length, 0);
	const lengths = sections.map((section) => codePoints(section.text).length);
	const total = fixed + lengths.reduce((sum, length) => sum + length, 0);
	const limits = [...lengths];
	if (total > STATE_NOTE_LIMIT) {
		// A fair share for each section, shortest first: a short one gives its rest to the longer ones.
		let left = Math.max(0, STATE_NOTE_LIMIT - fixed);
		let rest = sections.length;
		const byLength = sections.map((_, i) => i).sort((a, b) => lengths[a] - lengths[b]);
		for (const i of byLength) {
			const share = Math.floor(left / rest);
			limits[i] = Math.min(lengths[i], share);
			left -= limits[i];
			rest -= 1;
		}
	}
	const parts = sections.map((section, i) => `${labels[i]}${cutMiddle(section.text, limits[i])}`);
	return [STATE_NOTE_HEADER, ...parts].join(sep);
}

function registerHooks(pi: ExtensionAPI): void {
	const markDue = (_event: unknown, ctx: ExtensionContext): void => {
		const slot = bind(pi, ctx);
		if (!slot) return;
		// Each registrant marks its own sources: two registrants do not set one source twice.
		for (const provider of state().registrants.get(pi) ?? []) slot.due.add(provider.source);
	};
	pi.on("session_compact", markDue);
	pi.on("session_tree", markDue);

	pi.on("before_agent_start", async (event, ctx) => {
		const slot = bind(pi, ctx);
		if (!slot) return undefined;
		const claim = slot.claim;
		// Another registrant took this emission. A registrant that sees the same ctx again is in a new emission.
		if (claim && claim.ctx === ctx && !claim.seen.has(pi)) {
			claim.seen.add(pi);
			return undefined;
		}
		slot.claim = { ctx, seen: new WeakSet([pi]) };
		if (slot.due.size === 0) return undefined;

		const sections: Array<{ source: StateNoteSource; text: string }> = [];
		for (const source of STATE_NOTE_ORDER) {
			if (!slot.due.has(source)) continue;
			const build = slot.providers.get(source);
			if (!build) continue;
			let result: string | undefined | typeof KEEP_DUE;
			try {
				result = await build(ctx, event);
			} catch {
				// A provider error keeps its section due; the other sections still go.
				result = KEEP_DUE;
			}
			if (result === KEEP_DUE) continue;
			slot.due.delete(source);
			if (typeof result === "string" && result.trim() !== "") sections.push({ source, text: result });
		}
		if (sections.length === 0) return undefined;
		const details: StateNoteDetails = { sections: sections.map((section) => section.source) };
		return {
			message: {
				customType: STATE_NOTE_MESSAGE_TYPE,
				content: formatStateNote(sections),
				display: false,
				details,
			},
		};
	});
}

/** The state note of `pi`. The hooks are registered once for each `pi` object. */
export function stateNote(pi: ExtensionAPI): StateNote {
	return {
		provide(source, build, options = {}): void {
			const s = state();
			let providers = s.registrants.get(pi);
			if (!providers) {
				providers = [];
				s.registrants.set(pi, providers);
				registerHooks(pi);
			}
			const provider: Provider = { source, build, dueAtStart: options.dueAtStart === true };
			const at = providers.findIndex((p) => p.source === source);
			if (at >= 0) providers[at] = provider;
			else providers.push(provider);
		},
		start(ctx): void {
			const slot = bind(pi, ctx);
			if (!slot) return;
			for (const provider of state().registrants.get(pi) ?? []) {
				slot.due.delete(provider.source);
				if (provider.dueAtStart) slot.due.add(provider.source);
			}
		},
		end(ctx): void {
			const id = sessionId(ctx);
			if (id !== undefined) state().sessions.delete(id);
		},
	};
}

/** Test reset: drop the shared slot. */
export function __resetStateNote(): void {
	delete (globalThis as Record<symbol, unknown>)[STATE_KEY];
}
