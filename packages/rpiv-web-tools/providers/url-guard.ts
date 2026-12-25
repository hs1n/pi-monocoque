/**
 * SSRF guard for `web_fetch`: a URL is fetched only when its host is public.
 * A host is checked as an IP literal, and a name is resolved and refused when
 * any address it resolves to is private, loopback, link-local or otherwise not
 * routable on the public internet. `fetch-helpers` runs it again on every
 * redirect hop.
 *
 * Limit: the check and the connection resolve the name separately, so a DNS
 * server that answers differently within that window (DNS rebinding) is not
 * stopped. Pinning the connection needs an HTTP client with a custom lookup,
 * which this package does not depend on.
 */

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export type HostLookup = (hostname: string) => Promise<string[]>;

const defaultLookup: HostLookup = async (hostname) =>
	(await lookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address);

let hostLookup: HostLookup = defaultLookup;

/** Replace DNS resolution, for tests. Returns a function that restores the previous one. */
export function setHostLookup(next: HostLookup): () => void {
	const previous = hostLookup;
	hostLookup = next;
	return () => {
		hostLookup = previous;
	};
}

const SUPPORTED_HTTP_PROTOCOLS = new Set(["http:", "https:"]);

function isPrivateIPv4(address: string): boolean {
	const [a, b, c] = address.split(".").map(Number);
	if (a === 0 || a === 10 || a === 127) return true; // this network, RFC 1918, loopback
	if (a === 100 && b >= 64 && b <= 127) return true; // carrier-grade NAT, incl. 100.100.100.200 metadata
	if (a === 169 && b === 254) return true; // link-local, incl. 169.254.169.254 metadata
	if (a === 172 && b >= 16 && b <= 31) return true; // RFC 1918
	if (a === 192 && b === 168) return true; // RFC 1918
	if (a === 192 && b === 0 && c === 0) return true; // IETF protocol assignments (192.0.0.0/24 only)
	// 198.18.0.0/15 (benchmarking) is not refused: proxy tools in fake-IP mode
	// (Clash, Surge) resolve every name into it, and it reaches the proxy, not a LAN.
	return a >= 224; // multicast and reserved
}

/** The eight 16-bit groups of an IPv6 address (`isIP` already accepted it), a trailing IPv4 part included. */
function ipv6Groups(address: string): number[] {
	let text = address.toLowerCase();
	const v4 = text.match(/(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
	if (v4) {
		const [a, b, c, d] = v4.slice(1).map(Number);
		text = `${text.slice(0, v4.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
	}
	const [head, tail] = text.includes("::") ? text.split("::") : [text, undefined];
	const left = head ? head.split(":") : [];
	const right = tail ? tail.split(":") : [];
	const zeros = tail === undefined ? [] : Array(8 - left.length - right.length).fill("0");
	return [...left, ...zeros, ...right].map((group) => Number.parseInt(group || "0", 16));
}

function groupsToIPv4(high: number, low: number): string {
	return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");
}

function isPrivateIPv6(address: string): boolean {
	const g = ipv6Groups(address);
	const zeroUpTo = (n: number) => g.slice(0, n).every((group) => group === 0);
	if (zeroUpTo(8)) return true; // ::
	if (zeroUpTo(7) && g[7] === 1) return true; // ::1
	// IPv4 inside IPv6: mapped ::ffff:a.b.c.d, compatible ::a.b.c.d, SIIT ::ffff:0:a.b.c.d,
	// and NAT64 64:ff9b::a.b.c.d. Each reaches the IPv4 address, so check that.
	if (zeroUpTo(5) && g[5] === 0xffff) return isPrivateIPv4(groupsToIPv4(g[6], g[7]));
	if (zeroUpTo(6)) return isPrivateIPv4(groupsToIPv4(g[6], g[7]));
	if (zeroUpTo(4) && g[4] === 0xffff && g[5] === 0) return isPrivateIPv4(groupsToIPv4(g[6], g[7]));
	if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((group) => group === 0)) {
		return isPrivateIPv4(groupsToIPv4(g[6], g[7]));
	}
	if ((g[0] & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
	if ((g[0] & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
	if ((g[0] & 0xff00) === 0xff00) return true; // multicast
	return false;
}

/** Whether an IP address must not be fetched. A string that is not an IP address is not private. */
export function isPrivateAddress(address: string): boolean {
	const version = isIP(address);
	if (version === 4) return isPrivateIPv4(address);
	if (version === 6) return isPrivateIPv6(address);
	return false;
}

function proxyConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
	return ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"].some(
		(name) => (env[name] ?? "").trim() !== "",
	);
}

function refuse(host: string): never {
	throw new Error(`Refusing to fetch private/loopback address: ${host}`);
}

/** Parse a URL and refuse a non-http(s) protocol or a host that is or resolves to a private address. */
export async function assertPublicHttpUrl(raw: string): Promise<URL> {
	let parsed: URL;
	try {
		parsed = new URL(raw);
	} catch {
		throw new Error(`Invalid URL: ${raw}`);
	}
	if (!SUPPORTED_HTTP_PROTOCOLS.has(parsed.protocol)) {
		throw new Error(`Unsupported URL protocol: ${parsed.protocol}. Only http and https are supported.`);
	}
	const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
	if (host === "localhost" || host.endsWith(".localhost")) refuse(parsed.hostname);
	if (isIP(host) !== 0) {
		if (isPrivateAddress(host)) refuse(parsed.hostname);
		return parsed;
	}
	let addresses: string[];
	try {
		addresses = await hostLookup(host);
	} catch {
		// Behind an HTTP proxy a machine may have no DNS of its own: the proxy
		// resolves the name, so the request is left to it. IP literals and
		// `localhost` were refused above either way.
		if (proxyConfigured()) return parsed;
		throw new Error(`Could not resolve host: ${parsed.hostname}`);
	}
	if (addresses.length === 0 || addresses.some(isPrivateAddress)) refuse(parsed.hostname);
	return parsed;
}
