/**
 * One line of untrusted desk text, safe to print or to hand to a model: C0/C1
 * controls (ESC included), DEL and bidi overrides become spaces, and whitespace
 * runs collapse to one space.
 */
export function clean(value: string): string {
	return value
		.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}
