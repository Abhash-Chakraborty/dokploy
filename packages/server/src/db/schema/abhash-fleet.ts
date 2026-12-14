import {
	boolean,
	index,
	jsonb,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
} from "drizzle-orm/pg-core";
import { nanoid } from "nanoid";
import { organization } from "./account";
import { server } from "./server";

export type ServerHealth = "unknown" | "online" | "degraded" | "offline";

export type ServerFacts = {
	os?: string;
	kernel?: string;
	cpuCores?: number;
	memoryMb?: number;
	diskUsedPercent?: number;
	load1?: number;
	uptimeSeconds?: number;
	dockerVersion?: string;
	swarm?: string;
	collectedAt?: string;
};

export const abhashServerGroup = pgTable(
	"abhash_server_group",
	{
		id: text("id")
			.primaryKey()
			.$defaultFn(() => nanoid()),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		name: text("name").notNull(),
		description: text("description").notNull().default(""),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(t) => [
		uniqueIndex("abhash_server_group_name_idx").on(t.organizationId, t.name),
	],
);

/** Where Dokploy reaches a server while its preferred path is down. */
export type ConnectPathState = {
	address: string;
	/** The network's name, or null for the public address. */
	network: string | null;
	providerId: string | null;
	/** The path Dokploy prefers but couldn't reach. */
	preferredAddress: string;
	preferredNetwork: string | null;
	reason: string;
	since: string;
};

/**
 * Everything the command centre knows about a server beyond upstream's row:
 * how to reach it, its pinned host key, what it is for, and how it looked
 * the last time we asked.
 */
export const abhashServerMeta = pgTable(
	"abhash_server_meta",
	{
		serverId: text("server_id")
			.primaryKey()
			.references(() => server.serverId, { onDelete: "cascade" }),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		groupId: text("group_id").references(() => abhashServerGroup.id, {
			onDelete: "set null",
		}),
		tags: text("tags").array().notNull().default([]),
		/** prod, staging, dev — free text, used for filtering and guard rails. */
		environmentLabel: text("environment_label"),
		/** Which address Dokploy connects to: the public one or the mesh. */
		connectVia: text("connect_via")
			.$type<"public" | "mesh">()
			.notNull()
			.default("public"),
		/** Trusted on first use; a change blocks connections until accepted. */
		hostKey: text("host_key"),
		hostKeyMismatch: boolean("host_key_mismatch").notNull().default(false),
		/** Set while Dokploy reaches the server through a failover path. */
		connectPath: jsonb("connect_path").$type<ConnectPathState>(),
		/**
		 * Where public DNS should point. The registered address may be a mesh
		 * one; these come from the server itself or from a person.
		 */
		publicIpv4: text("public_ipv4"),
		publicIpv6: text("public_ipv6"),
		/** "manual" when a person set the addresses; detection leaves those alone. */
		publicIpSource: text("public_ip_source").$type<"detected" | "manual">(),
		publicIpCheckedAt: timestamp("public_ip_checked_at"),
		health: text("health").$type<ServerHealth>().notNull().default("unknown"),
		healthMessage: text("health_message"),
		facts: jsonb("facts").$type<ServerFacts>(),
		maintenance: boolean("maintenance").notNull().default(false),
		lastSeenAt: timestamp("last_seen_at"),
		updatedAt: timestamp("updated_at").defaultNow().notNull(),
	},
	(t) => [
		index("abhash_server_meta_org_idx").on(t.organizationId),
		index("abhash_server_meta_health_idx").on(t.health),
	],
);
