import { eq } from "drizzle-orm";
import { scheduleJob } from "node-schedule";
import { db } from "../../../db";
import { abhashMeshProvider } from "../../../db/schema";
import { latestVersion, recordPolicyVersion } from "./policy";
import { openPolicyPullRequest } from "./repo";
import { clientFor, type ProviderRow, syncPeers } from "./service";

let started = false;

const errorText = (error: unknown) =>
	(error instanceof Error ? error.message : String(error)).slice(0, 500);

/**
 * One pass over an active provider: match peers to servers, keep Dokploy's
 * own peer in the control group, and note policy edits made in the
 * provider's dashboard.
 */
export const watchProvider = async (row: ProviderRow) => {
	try {
		await syncPeers(row.organizationId);
	} catch (error) {
		await db
			.update(abhashMeshProvider)
			.set({ lastSyncError: errorText(error) })
			.where(eq(abhashMeshProvider.id, row.id));
		return;
	}
	const client = await clientFor(row);
	if (row.controlPeerId && client.ensureControlPeer) {
		await client
			.ensureControlPeer(row.controlPeerId)
			.catch((error) =>
				console.error("[mesh] control peer:", errorText(error)),
			);
	}
	if (!client.readPolicy) return;
	const document = await client.readPolicy().catch(() => null);
	if (!document) return;
	const first = !(await latestVersion(row.id));
	const recorded = await recordPolicyVersion({
		providerId: row.id,
		content: document.content,
		source: "provider",
		etag: document.version,
		note: first ? "First version Dokploy saw" : "Changed outside Dokploy",
	});
	if (recorded && !first) {
		await openPolicyPullRequest(
			row,
			document.content,
			`The policy of ${row.name} was changed outside Dokploy.`,
		).catch((error) => console.error("[mesh] pull request:", errorText(error)));
	}
};

/** Every 5 minutes, in this process, whether or not background jobs are on. */
export const startMeshWatch = () => {
	if (started) return;
	started = true;
	scheduleJob("mesh-watch", "*/5 * * * *", async () => {
		const rows = await db.query.abhashMeshProvider
			.findMany({ where: eq(abhashMeshProvider.active, true) })
			.catch(() => []);
		for (const row of rows) {
			await watchProvider(row).catch((error) =>
				console.error("[mesh] watch failed:", errorText(error)),
			);
		}
	});
};
