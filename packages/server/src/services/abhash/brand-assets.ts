import fs from "node:fs/promises";
import path from "node:path";
import { paths } from "../../constants";

/**
 * Brand images (logos, favicons, link previews) kept by Dokploy itself in
 * /etc/dokploy/brand and served publicly at /brand/<name>. The sign-in page,
 * favicon and link previews load them before anyone is signed in, so the
 * route needs no session. Only the owner can add or remove files.
 */

export const BRAND_URL_PREFIX = "/brand/";
export const BRAND_MAX_BYTES = 2 * 1024 * 1024;

const TYPES = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	webp: "image/webp",
	gif: "image/gif",
	ico: "image/x-icon",
	svg: "image/svg+xml",
} as const;

type Extension = keyof typeof TYPES;

const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/;

export const brandDir = () => path.join(paths().BASE_PATH, "brand");

const extensionOf = (name: string) =>
	name.slice(name.lastIndexOf(".") + 1).toLowerCase() as Extension;

/** A file name we are willing to store and serve: lower case, no paths, image extension. */
export const isBrandFileName = (name: string) =>
	NAME_RE.test(name) &&
	!name.includes("..") &&
	name.includes(".") &&
	extensionOf(name) in TYPES;

export const brandContentType = (name: string) =>
	isBrandFileName(name) ? TYPES[extensionOf(name)] : null;

/** Turns "SAITS Logo (dark).PNG" into "saits-logo-dark.png". */
export const toBrandFileName = (original: string) => {
	const base = path.basename(original.replace(/\\/g, "/")).toLowerCase();
	const dot = base.lastIndexOf(".");
	const ext = dot > 0 ? base.slice(dot + 1) : "";
	const stem = (dot > 0 ? base.slice(0, dot) : base)
		.replace(/[^a-z0-9._-]+/g, "-")
		.replace(/\.{2,}/g, ".")
		.replace(/^[^a-z0-9]+|[-._]+$/g, "")
		.slice(0, 70);
	const name = `${stem || "image"}.${ext}`;
	return isBrandFileName(name) ? name : null;
};

const startsWith = (bytes: Buffer, signature: number[], offset = 0) =>
	signature.every((byte, index) => bytes[offset + index] === byte);

/** Checks that the bytes really are the image type the extension claims. */
export const looksLikeImage = (name: string, bytes: Buffer) => {
	switch (extensionOf(name)) {
		case "png":
			return startsWith(
				bytes,
				[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
			);
		case "jpg":
		case "jpeg":
			return startsWith(bytes, [0xff, 0xd8, 0xff]);
		case "gif":
			return startsWith(bytes, [0x47, 0x49, 0x46, 0x38]);
		case "webp":
			return (
				startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
				startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)
			);
		case "ico":
			return startsWith(bytes, [0x00, 0x00, 0x01, 0x00]);
		case "svg": {
			const text = bytes.subarray(0, 4096).toString("utf8").trimStart();
			return /^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(
				text,
			);
		}
		default:
			return false;
	}
};

export type BrandAsset = { name: string; size: number; updatedAt: string };

export const listBrandAssets = async (dir = brandDir()) => {
	const entries = await fs
		.readdir(dir, { withFileTypes: true })
		.catch((error: NodeJS.ErrnoException) => {
			if (error.code === "ENOENT") return [];
			throw error;
		});
	const assets: BrandAsset[] = [];
	for (const entry of entries) {
		if (!entry.isFile() || !isBrandFileName(entry.name)) continue;
		const stat = await fs.stat(path.join(dir, entry.name));
		assets.push({
			name: entry.name,
			size: stat.size,
			updatedAt: stat.mtime.toISOString(),
		});
	}
	return assets.sort((a, b) => a.name.localeCompare(b.name));
};

export class BrandAssetError extends Error {}

export const saveBrandAsset = async (
	originalName: string,
	bytes: Buffer,
	dir = brandDir(),
) => {
	const name = toBrandFileName(originalName);
	if (!name) {
		throw new BrandAssetError("Use a PNG, JPEG, WebP, GIF, ICO or SVG file.");
	}
	if (bytes.length === 0) throw new BrandAssetError("The file is empty.");
	if (bytes.length > BRAND_MAX_BYTES) {
		throw new BrandAssetError("Images can be at most 2 MB.");
	}
	if (!looksLikeImage(name, bytes)) {
		throw new BrandAssetError(
			`The file content does not match its .${extensionOf(name)} extension.`,
		);
	}
	await fs.mkdir(dir, { recursive: true });
	const target = path.join(dir, name);
	const temp = path.join(dir, `.${name}.${process.pid}.tmp`);
	await fs.writeFile(temp, bytes, { mode: 0o644 });
	await fs.rename(temp, target);
	return name;
};

export const deleteBrandAsset = async (name: string, dir = brandDir()) => {
	if (!isBrandFileName(name)) throw new BrandAssetError("Unknown image.");
	await fs.rm(path.join(dir, name), { force: true });
};

/** Absolute path of a servable brand file, or null when the name is not one. */
export const brandAssetPath = (name: string, dir = brandDir()) =>
	isBrandFileName(name) ? path.join(dir, name) : null;

/** Which branding settings point at /brand/<name>, so we can refuse to delete an image in use. */
export const brandAssetUsage = (
	name: string,
	urls: Record<string, string | null | undefined>,
) =>
	Object.entries(urls)
		.filter(([, url]) => {
			if (!url) return false;
			try {
				const { pathname } = new URL(url, "http://local");
				return decodeURIComponent(pathname) === `${BRAND_URL_PREFIX}${name}`;
			} catch {
				return false;
			}
		})
		.map(([key]) => key);
