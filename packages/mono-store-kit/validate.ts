/** Builds the error a store throws for bad input or a schema newer than the code. */
export type ErrorFactory = (message: string) => Error;

export interface TextValidators {
	/** The value, or `fail` naming the field when it is longer than `max`. */
	withinLimit(value: string, field: string, max: number): string;
	/** A trimmed non-empty string of at most `max` characters, or `fail` naming the field. */
	required(value: string, field: string, max: number): string;
	/** Trimmed, or null when blank or absent; at most `max` characters. */
	optional(value: string | null | undefined, field: string, max: number): string | null;
}

/** Validation helpers that throw the consumer store's own error type. */
export function createTextValidators(fail: ErrorFactory): TextValidators {
	const withinLimit = (value: string, field: string, max: number): string => {
		if (value.length > max) throw fail(`${field} is longer than ${max} characters`);
		return value;
	};
	return {
		withinLimit,
		required(value, field, max) {
			const trimmed = value.trim();
			if (!trimmed) throw fail(`${field} is empty`);
			return withinLimit(trimmed, field, max);
		},
		optional(value, field, max) {
			const trimmed = value?.trim();
			return trimmed ? withinLimit(trimmed, field, max) : null;
		},
	};
}

/** A string row value, or undefined for any other SQLite value. */
export function rowText(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}
