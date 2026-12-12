import {
	boolean,
	index,
	integer,
	jsonb,
	pgTable,
	text,
	timestamp,
} from "drizzle-orm/pg-core";
import { organization } from "./account";
import { server } from "./server";

export type BaselinePiece =
	| "firewall"
	| "ssh"
	| "fail2ban"
	| "updates"
	| "sysctl";

export type BaselineStepStatus = "applied" | "unchanged" | "skipped" | "failed";

export type BaselineStep = {
	piece: BaselinePiece;
	status: BaselineStepStatus;
	detail: string;
};

/** A port that was open and in use before the baseline, and stays that way until you narrow it. */
export type KeptPort = {
	protocol: "tcp" | "udp";
	port: number;
	/** input for the host's own listeners, docker for published container ports. */
	chain: "input" | "docker";
	scope: "any" | "mesh" | "closed";
	/** What was listening, e.g. "docker-proxy" or "node". */
	process: string;
	keptAt: string;
};

export type BaselineResult = {
	at: string;
	steps: BaselineStep[];
	kept: KeptPort[];
	/** The server's own ufw rules that were left alone. */
	ownRules: number;
	/** Someone signed in with a password in the last 30 days, so passwords stay on. */
	passwordLogins: number;
	rolledBack: boolean;
	error: string | null;
	/** What the drift check compares against: the firewall hash and file checksums. */
	expected?: {
		firewallHash: string | null;
		sshd: string | null;
		sysctl: string | null;
		fail2ban: boolean;
		updates: boolean;
	};
};

export type BaselineDrift = {
	at: string;
	changed: { piece: BaselinePiece; detail: string }[];
	restored: boolean;
};

/**
 * What the security baseline did on each server, and on the host Dokploy runs
 * on (target "host", no server row). A row whose version is older than the
 * code's is applied again on startup.
 */
export const abhashServerBaseline = pgTable(
	"abhash_server_baseline",
	{
		/** The server id, or "host". */
		target: text("target").primaryKey(),
		serverId: text("server_id").references(() => server.serverId, {
			onDelete: "cascade",
		}),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		version: integer("version").notNull().default(0),
		status: text("status")
			.$type<"pending" | "applying" | "applied" | "partial" | "failed">()
			.notNull()
			.default("pending"),
		lastResult: jsonb("last_result").$type<BaselineResult>(),
		optedOut: boolean("opted_out").notNull().default(false),
		/** Pieces switched off for this server. */
		disabledPieces: text("disabled_pieces")
			.array()
			.$type<BaselinePiece[]>()
			.notNull()
			.default([]),
		keptPorts: jsonb("kept_ports").$type<KeptPort[]>().notNull().default([]),
		/** Databases whose published port stays open to the internet on purpose. */
		openDatabases: text("open_databases").array().notNull().default([]),
		/** Turn password login off even though someone used it recently. */
		passwordOff: boolean("password_off").notNull().default(false),
		driftAction: text("drift_action")
			.$type<"notify" | "restore">()
			.notNull()
			.default("notify"),
		lastDrift: jsonb("last_drift").$type<BaselineDrift>(),
		appliedAt: timestamp("applied_at"),
		updatedAt: timestamp("updated_at").defaultNow().notNull(),
	},
	(t) => [index("abhash_server_baseline_org_idx").on(t.organizationId)],
);
