import type { FetchResponse } from "../types.js";

// Generic URL specialist contract. A UrlInterceptor inspects a fetch target
// before the plain HTTP fetch runs; if it owns the URL it
// returns a FetchResponse, otherwise it returns null and the dispatcher
// falls through to the next interceptor (and ultimately to the plain HTTP fetch).
// Cheap rejection (URL parse + host check) MUST be the common path so
// unrelated URLs don't pay for chain registration.
export interface UrlInterceptor {
	readonly name: string;
	intercept(url: string, opts: { raw: boolean; signal?: AbortSignal }): Promise<FetchResponse | null>;
}
