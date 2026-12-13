import { sql } from "drizzle-orm";
import {
	boolean,
	index,
	jsonb,
	pgTable,
	primaryKey,
	text,
	timestamp,
	uniqueIndex,
} from "drizzle-orm/pg-core";
import { nanoid } from "nanoid";
import { organization } from "./account";
import { server } from "./server";

export type MeshKind = "netbird" | "headscale" | "tailscale";

export type MeshSettings = {
	/** Groups and tags Dokploy manages; it never touches anything else. */
	groupPrefix: string;
	/** Servers join with DNS management off, so container DNS is untouched. */
	manageDns: boolean;
	sshPort: number;
	/** Swarm over the mesh needs a smaller overlay MTU than the default. */
	swarmOverMesh: boolean;
	/** NetBird only: post-quantum keys on top of WireGuard, permissive so older peers still connect. */
	rosenpass?: boolean;
	/**
	 * The network's address range. Headscale: set by hand, since its API
	 * doesn't say. NetBird: read from the account during sync. Tailscale is
	 * always 100.64.0.0/10. Only private or CGNAT ranges of /28 or wider count.
	 */
	networkRange?: string;
	/** The address of the peer Dokploy runs on, cached during sync. */
	controlPeerIp?: string;
	/**
	 * The interface this network's traffic arrives on, when it isn't the
	 * client's default (wt0 for NetBird, tailscale0 for the Tailscale client).
	 * With several networks, firewall rules match it as well as the range.
	 */
	interfaceName?: string;
};

/** A file in a GitHub repository that holds the network's policy. */
export type MeshPolicyRepo = {
	githubId: string;
	owner: string;
	repo: string;
	branch: string;
	path: string;
	/** Open a pull request when the policy changes outside the repository. */
	pullRequests: boolean;
};

export const DEFAULT_MESH_SETTINGS: MeshSettings = {
	groupPrefix: "dokploy",
	manageDns: false,
	sshPort: 22,
	swarmOverMesh: false,
};

/**
 * A network Dokploy manages. Usually one provider is active per
 * organization. With "more than one secure network" on, several can be
 * active and one of them is preferred: Dokploy connects over the preferred
 * network and only fails over to the others.
 */
export const abhashMeshProvider = pgTable(
	"abhash_mesh_provider",
	{
		id: text("id")
			.primaryKey()
			.$defaultFn(() => nanoid()),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		kind: text("kind").$type<MeshKind>().notNull(),
		name: text("name").notNull(),
		/** Management URL: self-hosted NetBird, Headscale, or Tailscale's API. */
		baseUrl: text("base_url").notNull(),
		/** ${{secret.NAME}} for the API token; the value never lives here. */
		tokenRef: text("token_ref").notNull(),
		settings: jsonb("settings")
			.$type<MeshSettings>()
			.notNull()
			.default(DEFAULT_MESH_SETTINGS),
		active: boolean("active").notNull().default(false),
		/** The network Dokploy tries first; at most one per organization. */
		preferred: boolean("preferred").notNull().default(false),
		lastSyncAt: timestamp("last_sync_at"),
		lastSyncError: text("last_sync_error"),
		/** The peer Dokploy itself runs on; it goes into the control group or tag. */
		controlPeerId: text("control_peer_id"),
		policyRepo: jsonb("policy_repo").$type<MeshPolicyRepo>(),
		createdBy: text("created_by"),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(t) => [
		uniqueIndex("abhash_mesh_provider_name_idx").on(t.organizationId, t.name),
		// At most one preferred provider per organization.
		uniqueIndex("abhash_mesh_provider_preferred_idx")
			.on(t.organizationId)
			.where(sql`${t.preferred}`),
	],
);

export type MeshPeerStatus = "unknown" | "connected" | "disconnected";

/** A server's membership in one network; a server can be in several. */
export const abhashServerMesh = pgTable(
	"abhash_server_mesh",
	{
		serverId: text("server_id")
			.notNull()
			.references(() => server.serverId, { onDelete: "cascade" }),
		providerId: text("provider_id")
			.notNull()
			.references(() => abhashMeshProvider.id, { onDelete: "cascade" }),
		peerId: text("peer_id"),
		meshIp: text("mesh_ip"),
		meshHostname: text("mesh_hostname"),
		status: text("status").$type<MeshPeerStatus>().notNull().default("unknown"),
		clientVersion: text("client_version"),
		/** Adopted peers were already in the mesh; Dokploy did not enroll them. */
		adopted: boolean("adopted").notNull().default(false),
		joinedAt: timestamp("joined_at"),
		lastSeenAt: timestamp("last_seen_at"),
	},
	(t) => [
		primaryKey({
			name: "abhash_server_mesh_server_provider_pk",
			columns: [t.serverId, t.providerId],
		}),
		index("abhash_server_mesh_provider_idx").on(t.providerId),
		index("abhash_server_mesh_server_idx").on(t.serverId),
	],
);

/** Per-organization switches for the secure network. */
export const abhashMeshOrg = pgTable("abhash_mesh_org", {
	organizationId: text("organization_id")
		.primaryKey()
		.references(() => organization.id, { onDelete: "cascade" }),
	/** Lets more than one provider be active at once. Off by default. */
	multiNetwork: boolean("multi_network").notNull().default(false),
	/**
	 * With several networks, Dokploy fails over only to the other secure
	 * networks. Falling back to a server's public address needs this on, so
	 * blocking the mesh can't push Dokploy onto the internet.
	 */
	publicFallback: boolean("public_fallback").notNull().default(false),
	updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export type MeshPolicySource = "dokploy" | "provider" | "repo";

/** Every version of a provider's policy file that Dokploy has seen. */
export const abhashMeshPolicyVersion = pgTable(
	"abhash_mesh_policy_version",
	{
		id: text("id")
			.primaryKey()
			.$defaultFn(() => nanoid()),
		providerId: text("provider_id")
			.notNull()
			.references(() => abhashMeshProvider.id, { onDelete: "cascade" }),
		content: text("content").notNull(),
		hash: text("hash").notNull(),
		/** The provider's own version marker (an ETag or update time), when it has one. */
		etag: text("etag"),
		source: text("source").$type<MeshPolicySource>().notNull(),
		actor: text("actor"),
		note: text("note"),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(t) => [
		index("abhash_mesh_policy_version_provider_idx").on(
			t.providerId,
			t.createdAt,
		),
	],
);
