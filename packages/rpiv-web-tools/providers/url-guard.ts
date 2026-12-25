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
	const [a, b] = address.split(".").map(Number);
	if (a === 0 || a === 10 || a === 127) return true; // this network, RFC 1918, loopback
	if (a === 100 && b >= 64 && b <= 127) return true; // carrier-grade NAT, incl. 100.100.100.200 metadata
	if (a === 169 && b === 254) return true; // link-local, incl. 169.254.169.254 metadata
	if (a === 172 && b >= 16 && b <= 31) return true; // RFC 1918
	if (a === 192 && b === 168) return true; // RFC 1918
	if (a === 192 && b === 0) return true; // IETF protocol assignments
	// 198.18.0.0/15 (benchmarking) is not refused: proxy tools in fake-IP mode
	// (Clash, Surge) resolve every name into it, and it reaches the proxy, not a LAN.
	return a >= 224; // multicast and reserved
}

/** The IPv4 address inside an IPv4-mapped or -compatible IPv6 address, if it is one. */
function embeddedIPv4(address: string): string | undefined {
	const match = address.match(/^(?:0{0,4}:){0,5}(?:ffff:)?((?:\d{1,3}\.){3}\d{1,3})$/);
	if (match) return match[1];
	const hex = address.match(/^(?:0{0,4}:){0,5}ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
	if (!hex) return undefined;
	const high = Number.parseInt(hex[1], 16);
	const low = Number.parseInt(hex[2], 16);
	return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");
}

function isPrivateIPv6(raw: string): boolean {
	const address = raw.toLowerCase();
	const mapped = embeddedIPv4(address.startsWith("::") ? address : address.replace(/^0+:/, "::"));
	if (mapped !== undefined) return isPrivateIPv4(mapped);
	if (address === "::" || address === "::1") return true;
	const first = Number.parseInt(address.split(":")[0] || "0", 16);
	if ((first & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
	if ((first & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
	if ((first & 0xff00) === 0xff00) return true; // multicast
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
