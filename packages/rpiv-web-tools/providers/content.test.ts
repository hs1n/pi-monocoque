import { describe, expect, it } from "vitest";
import { assertTextContentType, extractTitle, readBodyCapped } from "./fetch-helpers.js";

describe("assertTextContentType", () => {
	it.each(["text/html; charset=utf-8", "application/json", "application/rss+xml", "application/ld+json", ""])(
		"reads %j as text",
		(type) => {
			expect(() => assertTextContentType(type)).not.toThrow();
		},
	);

	it.each(["application/pdf", "application/zip", "image/png", "video/mp4"])("refuses %j", (type) => {
		expect(() => assertTextContentType(type)).toThrow("Unsupported content type");
	});
});

describe("readBodyCapped", () => {
	it("decodes the charset the header names", async () => {
		const gbk = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4]); // 中文 in GBK
		const { body } = await readBodyCapped(new Response(gbk), 100, "text/html; charset=gbk");
		expect(body).toBe("中文");
	});

	it("decodes the charset an HTML page declares", async () => {
		const head = new TextEncoder().encode('<meta charset="big5"><p>');
		const big5 = new Uint8Array([...head, 0xa4, 0xa4, 0xa4, 0xe5]); // 中文 in Big5
		const { body } = await readBodyCapped(new Response(big5), 100, "text/html");
		expect(body).toContain("中文");
	});

	it("refuses an untyped body that is binary", async () => {
		const pdfLike = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00, 0x01]);
		await expect(readBodyCapped(new Response(pdfLike), 100, "application/octet-stream")).rejects.toThrow("binary");
		const { body } = await readBodyCapped(new Response("plain"), 100, "application/octet-stream");
		expect(body).toBe("plain");
	});
});

describe("extractTitle", () => {
	it("decodes entities", () => {
		expect(extractTitle("<title>Q&amp;A &#8211; Docs</title>")).toBe("Q&A – Docs");
	});
});
