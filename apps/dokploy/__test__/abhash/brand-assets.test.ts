import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import {
	BRAND_MAX_BYTES,
	brandAssetUsage,
	deleteBrandAsset,
	isBrandFileName,
	listBrandAssets,
	looksLikeImage,
	saveBrandAsset,
	toBrandFileName,
} from "@dokploy/server/services/abhash/brand-assets";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { serveBrandAsset } from "@/server/brand";

const PNG = Buffer.from([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3,
]);
const SVG = Buffer.from(
	'<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"></svg>',
);

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "brand-"));
});
afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

describe("brand file names", () => {
	it("accepts plain image names only", () => {
		expect(isBrandFileName("mark-512.png")).toBe(true);
		expect(isBrandFileName("favicon-teal.svg")).toBe(true);
		expect(isBrandFileName("../etc/passwd.png")).toBe(false);
		expect(isBrandFileName("a/b.png")).toBe(false);
		expect(isBrandFileName(".hidden.png")).toBe(false);
		expect(isBrandFileName("page.html")).toBe(false);
		expect(isBrandFileName("noext")).toBe(false);
		expect(isBrandFileName("Mark.PNG")).toBe(false);
	});

	it("turns uploads into safe names", () => {
		expect(toBrandFileName("SAITS Logo (dark).PNG")).toBe(
			"saits-logo-dark.png",
		);
		expect(toBrandFileName("C:\\Users\\me\\og.jpg")).toBe("og.jpg");
		expect(toBrandFileName("../../x.svg")).toBe("x.svg");
		expect(toBrandFileName("script.html")).toBeNull();
		expect(toBrandFileName(".png")).toBeNull();
	});
});

describe("image content checks", () => {
	it("matches bytes to the extension", () => {
		expect(looksLikeImage("a.png", PNG)).toBe(true);
		expect(looksLikeImage("a.jpg", PNG)).toBe(false);
		expect(looksLikeImage("a.svg", SVG)).toBe(true);
		expect(looksLikeImage("a.svg", Buffer.from("<html><script>"))).toBe(false);
	});
});

describe("storing brand images", () => {
	it("saves, lists and deletes", async () => {
		expect(await saveBrandAsset("Mark 512.png", PNG, dir)).toBe("mark-512.png");
		await saveBrandAsset("logo.svg", SVG, dir);
		const assets = await listBrandAssets(dir);
		expect(assets.map((a) => a.name)).toEqual(["logo.svg", "mark-512.png"]);
		expect(assets[1]?.size).toBe(PNG.length);
		await deleteBrandAsset("logo.svg", dir);
		expect((await listBrandAssets(dir)).map((a) => a.name)).toEqual([
			"mark-512.png",
		]);
	});

	it("lists nothing when the folder does not exist yet", async () => {
		expect(await listBrandAssets(path.join(dir, "missing"))).toEqual([]);
	});

	it("refuses wrong types, fakes and big files", async () => {
		await expect(saveBrandAsset("x.html", PNG, dir)).rejects.toThrow(
			/PNG, JPEG/,
		);
		await expect(saveBrandAsset("x.png", SVG, dir)).rejects.toThrow(
			/does not match/,
		);
		await expect(
			saveBrandAsset(
				"x.png",
				Buffer.concat([PNG, Buffer.alloc(BRAND_MAX_BYTES)]),
				dir,
			),
		).rejects.toThrow(/2 MB/);
		expect(await listBrandAssets(dir)).toEqual([]);
	});

	it("finds settings that still use an image", () => {
		expect(
			brandAssetUsage("og.jpg", {
				ogImageUrl: "https://dokploy.example.com/brand/og.jpg",
				logoUrl: "https://dokploy.example.com/brand/og.jpg.png",
				faviconUrl: null,
			}),
		).toEqual(["ogImageUrl"]);
	});
});

const request = async (method: string, pathname: string, headers = {}) => {
	const res = new PassThrough() as unknown as ServerResponse & PassThrough;
	let status = 0;
	let sent: Record<string, unknown> = {};
	res.writeHead = ((code: number, h?: Record<string, unknown>) => {
		status = code;
		sent = h ?? {};
		return res;
	}) as never;
	const chunks: Buffer[] = [];
	res.on("data", (c: Buffer) => chunks.push(c));
	const done = new Promise((resolve) => res.on("finish", resolve));
	serveBrandAsset(
		{ method, headers } as IncomingMessage,
		res,
		new URL(pathname, "http://localhost"),
		dir,
	);
	await done;
	return { status, headers: sent, body: Buffer.concat(chunks) };
};

describe("serving /brand/", () => {
	it("serves a stored image with a sandboxed policy", async () => {
		await saveBrandAsset("logo.svg", SVG, dir);
		const res = await request("GET", "/brand/logo.svg");
		expect(res.status).toBe(200);
		expect(res.headers["content-type"]).toBe("image/svg+xml");
		expect(res.headers["x-content-type-options"]).toBe("nosniff");
		expect(String(res.headers["content-security-policy"])).toContain("sandbox");
		expect(res.body.equals(SVG)).toBe(true);

		const again = await request("GET", "/brand/logo.svg", {
			"if-none-match": res.headers.etag,
		});
		expect(again.status).toBe(304);
	});

	it("answers 404 for traversal and unknown files, 405 for writes", async () => {
		expect((await request("GET", "/brand/..%2F..%2Fetc%2Fpasswd")).status).toBe(
			404,
		);
		expect((await request("GET", "/brand/missing.png")).status).toBe(404);
		expect((await request("GET", "/brand/%E0%A4%A")).status).toBe(404);
		expect((await request("POST", "/brand/logo.svg")).status).toBe(405);
	});
});
