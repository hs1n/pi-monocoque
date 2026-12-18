/**
 * clickable — wrap a component so a left click opens something.
 *
 * Fullscreen alt-screen synthesizes a `click` only when the earlier `press`
 * was handled and captured a press target, so a left press is claimed without
 * requesting a render. Drags and wheel events stay unhandled; on a clickable
 * row, a primary drag does not start text selection. In regular mode the
 * terminal owns the mouse, so no event arrives and the keyboard path remains
 * the way to open the overlay.
 */

import { type Component, MouseRegion, type TuiMouseEvent } from "@earendil-works/pi-tui";

function handleClick(
	event: TuiMouseEvent,
	onClick: () => boolean,
): { handled: true; render: false } | { handled: true } | undefined {
	if (event.button !== "left") return undefined;
	if (event.type === "press") return { handled: true, render: false };
	if (event.type !== "click") return undefined;
	try {
		if (!onClick()) return undefined;
	} catch {
		// best effort: a click listener must never break rendering
		return undefined;
	}
	return { handled: true };
}

export function makeClickable(child: Component, onOpen?: () => boolean | undefined): Component {
	if (!onOpen) return child;
	return new MouseRegion(child, (event) => handleClick(event, () => onOpen() !== false));
}

/** Wrap rendered lines so a left click reports the clicked line index (zero-based). `onPick` returns false when the line has no target. */
export function makeClickableLines(lines: readonly string[], onPick: (lineIndex: number) => boolean): Component {
	const base: Component = {
		render: () => lines,
		invalidate() {},
	};
	return new MouseRegion(base, (event) => handleClick(event, () => onPick(event.y)));
}
