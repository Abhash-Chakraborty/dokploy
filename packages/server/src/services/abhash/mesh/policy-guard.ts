import { createHash } from "node:crypto";

/**
 * The parts of a Tailscale-style policy file that belong to Dokploy, and the
 * checks that keep an edit from changing them or locking Dokploy out.
 */

export type TsGrant = {
	src?: string[];
	dst?: string[];
	ip?: string[];
	[key: string]: unknown;
};

export type TsPolicy = {
	tagOwners?: Record<string, string[]>;
	grants?: TsGrant[];
	acls?: {
		action?: string;
		src?: string[];
		dst?: string[];
		proto?: string;
		[key: string]: unknown;
	}[];
	postures?: Record<string, string[]>;
	groups?: Record<string, string[]>;
	[key: string]: unknown;
};

export const SWARM_IP = ["tcp:2377", "tcp:7946", "udp:7946", "udp:4789"];

export const sameSet = (a: string[] = [], b: string[] = []) =>
	a.length === b.length &&
	[...a].sort().join("\n") === [...b].sort().join("\n");

export const sameGrant = (a: TsGrant, b: TsGrant) =>
	sameSet(a.src, b.src) && sameSet(a.dst, b.dst) && sameSet(a.ip, b.ip);

export const describeGrant = (grant: TsGrant) =>
	`grant ${(grant.src ?? []).join(", ")} to ${(grant.dst ?? []).join(", ")} (${(grant.ip ?? []).join(", ")})`;

export const contentHash = (content: string) =>
	createHash("sha256").update(content).digest("hex").slice(0, 16);

export const dokployTags = (prefix: string) => ({
	control: `tag:${prefix}-control`,
	server: `tag:${prefix}-server`,
});

export const controlGrant = (prefix: string, sshPort: number): TsGrant => ({
	src: [dokployTags(prefix).control],
	dst: [dokployTags(prefix).server],
	ip: [`tcp:${sshPort}`, "tcp:4500"],
});

export const swarmGrant = (prefix: string): TsGrant => ({
	src: [dokployTags(prefix).server],
	dst: [dokployTags(prefix).server],
	ip: SWARM_IP,
});

/**
 * A grant Dokploy could have written: the control grant for any SSH port,
 * or the swarm grant, and nothing extra like `app`, `via` or posture.
 */
export const isDokployGrant = (prefix: string, grant: TsGrant) => {
	const keys = Object.keys(grant).sort().join(",");
	if (keys !== "dst,ip,src") return false;
	if (sameGrant(grant, swarmGrant(prefix))) return true;
	const ssh = grant.ip?.find((entry) => entry !== "tcp:4500");
	const port = Number(ssh?.match(/^tcp:(\d+)$/)?.[1]);
	return Number.isInteger(port) && sameGrant(grant, controlGrant(prefix, port));
};

const ownedTag = (prefix: string, tag: string) =>
	tag.startsWith(`tag:${prefix}-`);

const ownedPart = (prefix: string, policy: TsPolicy) => ({
	tagOwners: Object.entries(policy.tagOwners ?? {})
		.filter(([tag]) => ownedTag(prefix, tag))
		.map(([tag, owners]) => `${tag}=${[...owners].sort().join(",")}`)
		.sort(),
	grants: (policy.grants ?? [])
		.filter((grant) => isDokployGrant(prefix, grant))
		.map(describeGrant)
		.sort(),
});

/**
 * Problems with an edit of a Tailscale or Headscale policy: changes to the
 * entries Dokploy manages, and the loss of Dokploy's SSH path to servers.
 */
export const checkTailnetEdit = (
	prefix: string,
	sshPort: number,
	before: TsPolicy,
	after: TsPolicy,
) => {
	const problems: string[] = [];
	const was = ownedPart(prefix, before);
	const now = ownedPart(prefix, after);
	for (const key of ["tagOwners", "grants"] as const) {
		const removed = was[key].filter((entry) => !now[key].includes(entry));
		const added = now[key].filter((entry) => !was[key].includes(entry));
		for (const entry of removed) {
			problems.push(
				`${entry} is managed by Dokploy and can't be removed here; change it in the secure network settings`,
			);
		}
		for (const entry of added) {
			problems.push(
				`${entry} looks like one of Dokploy's entries; Dokploy adds those itself`,
			);
		}
	}
	const reaches = (policy: TsPolicy) =>
		(policy.grants ?? []).some((grant) =>
			sameGrant(grant, controlGrant(prefix, sshPort)),
		);
	if (reaches(before) && !reaches(after)) {
		problems.push(
			`This removes ${describeGrant(controlGrant(prefix, sshPort))}, the rule Dokploy uses to reach your servers over SSH`,
		);
	}
	return [...new Set(problems)];
};
