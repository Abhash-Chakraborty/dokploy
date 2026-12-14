import {
	boolean,
	customType,
	index,
	integer,
	jsonb,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
} from "drizzle-orm/pg-core";
import { nanoid } from "nanoid";
import { organization } from "./account";
import { server } from "./server";

export type FirewallMode = "off" | "audit" | "enforce";
export type RuleAction = "allow" | "deny" | "limit" | "reject";
export type RuleChain = "input" | "docker";
export type RuleProtocol = "tcp" | "udp";

type FirewallCheckFinding = {
	kind: string;
	message: string;
	container: string;
	port: number;
	network?: string;
	address?: string;
};

/** Stored shape of a reachability check; see firewall/reachability-logic. */
export type FirewallCheckRecord = {
	outcome:
		| "passed"
		| "rolled-back"
		| "applied-anyway"
		| "not-checked"
		| "audit";
	checkedAt: string;
	regressions: FirewallCheckFinding[];
	warnings: FirewallCheckFinding[];
	probes: { internal: number; published: number };
	notes: string[];
};

/**
 * Where traffic may come from. `mesh` and `control` resolve at compile time
 * to the mesh subnet and the address Dokploy connects from, so a rule keeps
 * meaning when those change. `mesh` with a provider id is that one network.
 */
export type RuleSource =
	| { kind: "any" }
	| { kind: "cidr"; value: string }
	| { kind: "mesh"; providerId?: string }
	| { kind: "control" }
	| { kind: "group"; groupId: string };

/**
 * The column is text, and a bare object handed to a text column is written
 * as "[object Object]": every source was lost and read back as "anywhere".
 * It is serialised here instead. What cannot be parsed comes back as a kind
 * the compiler does not know, which it drops rather than opens.
 */
const ruleSource = customType<{ data: RuleSource; driverData: string }>({
	dataType() {
		return "text";
	},
	toDriver(value) {
		return JSON.stringify(value);
	},
	fromDriver(value) {
		try {
			const parsed = JSON.parse(value) as RuleSource;
			if (parsed && typeof parsed === "object" && "kind" in parsed) {
				return parsed;
			}
		} catch {
			// Falls through to the unreadable marker.
		}
		return { kind: "unreadable" } as unknown as RuleSource;
	},
});

export const abhashFirewallPolicy = pgTable(
	"abhash_firewall_policy",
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
		uniqueIndex("abhash_firewall_policy_name_idx").on(t.organizationId, t.name),
	],
);

export const abhashFirewallRule = pgTable(
	"abhash_firewall_rule",
	{
		id: text("id")
			.primaryKey()
			.$defaultFn(() => nanoid()),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		policyId: text("policy_id").references(() => abhashFirewallPolicy.id, {
			onDelete: "cascade",
		}),
		serverId: text("server_id").references(() => server.serverId, {
			onDelete: "cascade",
		}),
		chain: text("chain").$type<RuleChain>().notNull().default("input"),
		action: text("action").$type<RuleAction>().notNull().default("allow"),
		protocol: text("protocol").$type<RuleProtocol>().notNull().default("tcp"),
		/** A single port or an inclusive range, e.g. 8000:8010. */
		port: text("port").notNull(),
		source: ruleSource("source").notNull(),
		comment: text("comment").notNull().default(""),
		priority: integer("priority").notNull().default(100),
		enabled: boolean("enabled").notNull().default(true),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(t) => [
		index("abhash_firewall_rule_policy_idx").on(t.policyId),
		index("abhash_firewall_rule_server_idx").on(t.serverId),
	],
);

export const abhashServerFirewall = pgTable("abhash_server_firewall", {
	serverId: text("server_id")
		.primaryKey()
		.references(() => server.serverId, { onDelete: "cascade" }),
	organizationId: text("organization_id")
		.notNull()
		.references(() => organization.id, { onDelete: "cascade" }),
	mode: text("mode").$type<FirewallMode>().notNull().default("off"),
	policyIds: text("policy_ids").array().notNull().default([]),
	/** Auto rules Dokploy derived but the admin switched off, by reason. */
	disabledAutoRules: text("disabled_auto_rules").array().notNull().default([]),
	appliedHash: text("applied_hash"),
	appliedAt: timestamp("applied_at"),
	driftedAt: timestamp("drifted_at"),
	lastError: text("last_error"),
	/** The reachability check around the last apply, or the last check on its own. */
	lastCheck: jsonb("last_check").$type<FirewallCheckRecord>(),
	/** Set while containers on the server are being blocked from each other. */
	internalBlockedAt: timestamp("internal_blocked_at"),
	internalBlocked: text("internal_blocked"),
	/** Bridge accounting rule counters at the last hourly check. */
	internalCounters: jsonb("internal_counters").$type<Record<string, number>>(),
	updatedAt: timestamp("updated_at").defaultNow().notNull(),
});
