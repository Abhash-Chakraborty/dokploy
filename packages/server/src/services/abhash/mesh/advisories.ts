import type { MeshDevice, MeshKey, MeshRoute, MeshRule } from "./types";

export type MeshAdvisory = {
	id: string;
	level: "warning" | "info";
	title: string;
	detail: string;
	tab: "devices" | "rules" | "routes" | "keys";
	names?: string[];
};

export type AdvisoryInput = {
	devices: MeshDevice[] | null;
	rules: MeshRule[] | null;
	routes: MeshRoute[] | null;
	keys: MeshKey[] | null;
	serverPeerIds: string[];
	controlPeerId: string | null;
	now?: Date;
};

const DAY = 86_400_000;
const STALE_DAYS = 30;
const LONG_KEY_DAYS = 30;

const isEveryone = (value: string) => {
	const name = value.trim().toLowerCase();
	return name === "*" || name === "all" || name === "*:*";
};

const allPorts = (ports: string[]) =>
	ports.length === 0 ||
	ports.some((port) => {
		const value = port.trim().toLowerCase();
		return value === "*" || value === "all" || value.endsWith(":*");
	});

const minorOf = (version?: string) => {
	const match = version?.match(/(\d+)\.(\d+)/);
	return match ? Number(match[1]) * 1000 + Number(match[2]) : null;
};

const plural = (count: number, one: string, many = `${one}s`) =>
	`${count} ${count === 1 ? one : many}`;

export const meshAdvisories = (input: AdvisoryInput): MeshAdvisory[] => {
	const now = (input.now ?? new Date()).getTime();
	const out: MeshAdvisory[] = [];
	const servers = new Set(input.serverPeerIds);
	if (input.controlPeerId) servers.add(input.controlPeerId);
	const devices = input.devices ?? [];

	const open = (input.rules ?? []).filter(
		(rule) =>
			rule.enabled &&
			rule.action !== "drop" &&
			rule.sources.some(isEveryone) &&
			rule.destinations.some(isEveryone) &&
			allPorts(rule.ports),
	);
	if (open.length) {
		out.push({
			id: "allow-all",
			level: "warning",
			title: "Every device can reach every other device",
			detail:
				"A rule lets everyone reach everything on every port, so one lost laptop reaches every server. Add rules per group (for example developers to staging on 22 and 443), then turn this one off.",
			tab: "rules",
			names: open.map((rule) => rule.name),
		});
	}

	const expiring = devices.filter(
		(device) =>
			(servers.has(device.id) || device.tags.length > 0) &&
			device.expiryDisabled === false,
	);
	if (expiring.length) {
		out.push({
			id: "server-expiry",
			level: "warning",
			title: `${plural(expiring.length, "server")} will drop off when the key expires`,
			detail:
				"Servers and tagged devices should never expire; when they do, nobody can reach them until someone signs them in again. Turn key expiry off for them under Devices.",
			tab: "devices",
			names: expiring.map((device) => device.name),
		});
	}

	const exitServers = (input.routes ?? []).filter(
		(route) =>
			route.exitNode &&
			route.enabled &&
			!!route.deviceId &&
			servers.has(route.deviceId),
	);
	if (exitServers.length) {
		const hosts = [
			...new Set(exitServers.map((route) => route.deviceName ?? route.network)),
		];
		const control =
			!!input.controlPeerId &&
			exitServers.some((route) => route.deviceId === input.controlPeerId);
		out.push({
			id: "exit-on-server",
			level: control ? "warning" : "info",
			title: control
				? "Dokploy's own machine carries other devices' internet traffic"
				: `${plural(hosts.length, "server")} act as exit nodes`,
			detail:
				"An exit node sends everyone's browsing through that machine: it adds load and puts outside traffic on a box that runs your apps. Prefer a small machine of its own, or limit who may use it with an access rule.",
			tab: "routes",
			names: hosts,
		});
	}

	const pendingRoutes = (input.routes ?? []).filter((route) => route.pending);
	if (pendingRoutes.length) {
		out.push({
			id: "pending-routes",
			level: "info",
			title: `${plural(pendingRoutes.length, "route")} waiting for approval`,
			detail:
				"A device offered a subnet or itself as an exit node. Approve it if you expected it, otherwise leave it off.",
			tab: "routes",
			names: pendingRoutes.map((route) => route.network),
		});
	}

	const longKeys = (input.keys ?? []).filter((key) => {
		if (!key.valid || key.revoked || !key.reusable) return false;
		if (!key.expiresAt) return true;
		return new Date(key.expiresAt).getTime() - now > LONG_KEY_DAYS * DAY;
	});
	if (longKeys.length) {
		out.push({
			id: "long-keys",
			level: "warning",
			title: `${plural(longKeys.length, "reusable join key")} valid for a long time`,
			detail: `Anyone holding a reusable key can add devices until it expires. Keep reusable keys under ${LONG_KEY_DAYS} days, or use one-time keys, and revoke ones you no longer need.`,
			tab: "keys",
			names: longKeys.map((key) => key.name),
		});
	}

	const stale = devices.filter(
		(device) =>
			!device.connected &&
			!!device.lastSeen &&
			now - new Date(device.lastSeen).getTime() > STALE_DAYS * DAY,
	);
	if (stale.length) {
		out.push({
			id: "stale-devices",
			level: "info",
			title: `${plural(stale.length, "device")} not seen for over ${STALE_DAYS} days`,
			detail:
				"Old devices keep their access. Remove the ones that are gone, such as a replaced laptop or a deleted server.",
			tab: "devices",
			names: stale.map((device) => device.name),
		});
	}

	const versions = devices
		.map((device) => minorOf(device.version))
		.filter((value): value is number => value !== null);
	const newest = versions.length ? Math.max(...versions) : null;
	if (newest !== null) {
		const behind = devices.filter((device) => {
			const minor = minorOf(device.version);
			return minor !== null && newest - minor >= 5;
		});
		if (behind.length) {
			out.push({
				id: "old-clients",
				level: "info",
				title: `${plural(behind.length, "device")} on an old client`,
				detail: `They run a client at least five releases behind the newest one here (${Math.floor(newest / 1000)}.${newest % 1000}). Updates carry security fixes; update them from the device or its package manager.`,
				tab: "devices",
				names: behind.map((device) =>
					`${device.name} ${device.version ?? ""}`.trim(),
				),
			});
		}
	}

	return out.sort((a, b) =>
		a.level === b.level ? 0 : a.level === "warning" ? -1 : 1,
	);
};
