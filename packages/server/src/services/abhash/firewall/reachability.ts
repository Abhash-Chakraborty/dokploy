import { connect } from "node:net";
import { eq } from "drizzle-orm";
import { db } from "../../../db";
import { abhashServerMeta } from "../../../db/schema";
import { getWebServerSettings } from "../../web-server-settings";
import { execPooled } from "../ssh/pool";
import { asRoot } from "../ssh/root";
import {
	type Inventory,
	inventoryScript,
	PROBE_LIMITS,
	type PublishedResult,
	type PublishedState,
	type PublishedTarget,
	parseInternalProbes,
	parseInventory,
	planInternalProbes,
	planPublishedProbes,
	probeScript,
	type Snapshot,
} from "./reachability-logic";

export * from "./reachability-logic";

const tryPort = (
	address: string,
	port: number,
	timeoutMs: number,
): Promise<PublishedState> =>
	new Promise((resolve) => {
		const socket = connect({ host: address, port });
		let settled = false;
		const finish = (state: PublishedState) => {
			if (settled) return;
			settled = true;
			socket.destroy();
			resolve(state);
		};
		socket.setTimeout(timeoutMs, () => finish("timeout"));
		socket.once("connect", () => finish("open"));
		socket.once("error", (error: NodeJS.ErrnoException) =>
			finish(error.code === "ECONNREFUSED" ? "refused" : "error"),
		);
	});

const inBatches = async <T, R>(
	items: T[],
	size: number,
	run: (item: T) => Promise<R>,
) => {
	const results: R[] = [];
	for (let index = 0; index < items.length; index += size) {
		results.push(
			...(await Promise.all(items.slice(index, index + size).map(run))),
		);
	}
	return results;
};

/** Where Dokploy's probes come from, and the server's public address. */
export const probeAddresses = async (serverId: string) => {
	const [meta, web] = await Promise.all([
		db.query.abhashServerMeta.findFirst({
			where: eq(abhashServerMeta.serverId, serverId),
			columns: { publicIpv4: true },
		}),
		getWebServerSettings().catch(() => null),
	]);
	const proberIp = web?.serverIp || null;
	let publicIp = meta?.publicIpv4 ?? null;
	// From its own host Dokploy reaches its own address through Docker's
	// hairpin NAT, which says nothing about the internet.
	if (publicIp && publicIp === proberIp) publicIp = null;
	return { publicIp, proberIp };
};

/**
 * One reachability snapshot of a server. Only reads: an inventory over SSH,
 * container-to-container probes from throwaway containers, and published
 * ports tried from Dokploy itself.
 */
export const takeSnapshot = async (
	serverId: string,
	publicIp: string | null,
): Promise<{ snapshot: Snapshot; inventory: Inventory }> => {
	const notes: string[] = [];
	const listed = await execPooled(
		serverId,
		asRoot(inventoryScript(), "DOKPLOY_FWCHECK_INVENTORY"),
		{ timeoutMs: 30_000 },
	);
	if (!listed.stdout.includes("END") && !listed.stdout.includes("NODOCKER")) {
		throw new Error(
			`Could not list the containers: ${(listed.stderr || listed.stdout).slice(0, 300)}`,
		);
	}
	const inventory = parseInventory(listed.stdout);
	if (!inventory.docker) notes.push("Docker is not installed");
	if (!publicIp) {
		notes.push(
			"No public address known for this server; published ports bound to every address were not tried",
		);
	}

	const internalTargets = planInternalProbes(inventory);
	const publishedTargets = planPublishedProbes(inventory, publicIp);
	const [internalOut, published] = await Promise.all([
		internalTargets.length
			? execPooled(
					serverId,
					asRoot(
						probeScript(internalTargets, inventory.image),
						"DOKPLOY_FWCHECK_PROBE",
					),
					{ timeoutMs: 120_000 },
				)
			: Promise.resolve({ stdout: "END", stderr: "", exitCode: 0 }),
		inBatches(
			publishedTargets,
			32,
			async (target: PublishedTarget): Promise<PublishedResult> => ({
				...target,
				state: await tryPort(
					target.address,
					target.port,
					PROBE_LIMITS.timeoutSeconds * 1000,
				),
			}),
		),
	]);
	if (internalOut.stdout.includes("NOIMAGE")) {
		notes.push(
			"No busybox or alpine image and the pull failed; container-to-container traffic was not checked",
		);
	}
	const internal = internalOut.stdout.includes("NOIMAGE")
		? []
		: parseInternalProbes(internalOut.stdout, internalTargets);
	return {
		snapshot: {
			takenAt: new Date().toISOString(),
			internal,
			published,
			notes,
		},
		inventory,
	};
};
