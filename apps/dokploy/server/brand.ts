import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
	BRAND_URL_PREFIX,
	brandAssetPath,
	brandContentType,
} from "@dokploy/server/services/abhash/brand-assets";

/**
 * Serves /brand/<name> from /etc/dokploy/brand. Public on purpose: the
 * sign-in page, favicon and link previews load these before sign-in. SVGs
 * can carry script, so every response is sandboxed and never sniffed.
 */
export const isBrandRequest = (pathname: string) =>
	pathname.startsWith(BRAND_URL_PREFIX);

export const serveBrandAsset = (
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	dir?: string,
) => {
	if (req.method !== "GET" && req.method !== "HEAD") {
		res.writeHead(405, { allow: "GET, HEAD" }).end();
		return;
	}
	let name: string;
	try {
		name = decodeURIComponent(url.pathname.slice(BRAND_URL_PREFIX.length));
	} catch {
		res.writeHead(404).end();
		return;
	}
	const filePath = brandAssetPath(name, dir);
	const type = brandContentType(name);
	if (!filePath || !type) {
		res.writeHead(404).end();
		return;
	}
	let stat: fs.Stats;
	try {
		stat = fs.statSync(filePath);
	} catch {
		res.writeHead(404).end();
		return;
	}
	if (!stat.isFile()) {
		res.writeHead(404).end();
		return;
	}
	const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
	const headers = {
		"content-type": type,
		"cache-control": "public, max-age=300, must-revalidate",
		etag,
		"last-modified": stat.mtime.toUTCString(),
		"x-content-type-options": "nosniff",
		"content-security-policy":
			"default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
		"cross-origin-resource-policy": "cross-origin",
	};
	if (req.headers["if-none-match"] === etag) {
		res.writeHead(304, headers).end();
		return;
	}
	res.writeHead(200, { ...headers, "content-length": stat.size });
	if (req.method === "HEAD") {
		res.end();
		return;
	}
	fs.createReadStream(filePath).pipe(res);
};
