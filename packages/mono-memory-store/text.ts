/**
 * One line of untrusted memory text, safe to print or to hand to a model:
 * - C0/C1 controls (ESC included) and DEL become spaces, so no escape sequence
 *   reaches a terminal;
 * - format characters (`\\p{Cf}`: zero-width, bidi marks and overrides, soft
 *   hyphen, tag characters) and variation selectors are removed, so no text is
 *   hidden from the person reading it;
 * - whitespace runs (line and paragraph separators too) collapse to one space.
 */
export function clean(value: string): string {
	return value
		.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
		.replace(/[\p{Cf}\p{Variation_Selector}]/gu, "")
		.replace(/\s+/g, " ")
		.trim();
}
