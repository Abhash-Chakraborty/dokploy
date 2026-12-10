import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { validateRequest } from "@dokploy/server";
import {
	findPreviewByDeployment,
	PREVIEW_FILES,
	type PreviewFile,
	previewDir,
} from "@dokploy/server/services/abhash/previews";
import { checkServicePermissionAndAccess } from "@dokploy/server/services/permission";
import { sendJson } from "../http";

type Ctx = Parameters<typeof checkServicePermissionAndAccess>[0];

/** GET /api/previews/<deploymentId>/<file>: a deployment's screenshot, for members who can read its deployments. */
export default async function handler(
	req: IncomingMessage,
	res: ServerResponse,
	param: string,
) {
	if (req.method !== "GET" && req.method !== "HEAD") {
		res.setHeader("Allow", "GET, HEAD");
		sendJson(res, 405, { message: "Method not allowed" });
		return;
	}
	const [deploymentId, file] = param.split("/");
	if (!deploymentId || !PREVIEW_FILES.includes(file as PreviewFile)) {
		sendJson(res, 404, { message: "Not found" });
		return;
	}

	const { session, user } = await validateRequest(req);
	if (!user || !session) {
		sendJson(res, 401, { message: "Unauthorized" });
		return;
	}

	const preview = await findPreviewByDeployment(deploymentId);
	const serviceId = preview?.applicationId ?? preview?.composeId;
	if (!preview || preview.status !== "done" || !serviceId) {
		sendJson(res, 404, { message: "Not found" });
		return;
	}
	try {
		await checkServicePermissionAndAccess({ user, session } as Ctx, serviceId, {
			deployment: ["read"],
		});
	} catch {
		sendJson(res, 404, { message: "Not found" });
		return;
	}

	const filePath = path.join(previewDir(preview.deploymentId), file as string);
	const info = await stat(filePath).catch(() => null);
	if (!info?.isFile()) {
		sendJson(res, 404, { message: "Not found" });
		return;
	}
	// A deployment's stills never change in place; a new capture gets a new ?v= from capturedAt.
	res.writeHead(200, {
		"content-type": "image/webp",
		"content-length": info.size,
		"cache-control": "private, max-age=31536000, immutable",
		"x-content-type-options": "nosniff",
	});
	if (req.method === "HEAD") {
		res.end();
		return;
	}
	createReadStream(filePath).pipe(res);
}
