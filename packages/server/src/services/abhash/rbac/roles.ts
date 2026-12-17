import { and, eq } from "drizzle-orm";
import { db } from "../../../db";
import { organizationRole } from "../../../db/schema";
import {
	ac,
	adminRole,
	memberRole,
	ownerRole,
	type statements,
} from "../../../lib/access-control";

type Role = ReturnType<typeof ac.newRole>;
type Statements = typeof statements;
type Resource = keyof Statements;

/**
 * Resources whose actions apply to a project, environment or service, and
 * so can be granted per scope. Everything else is organization-level and
 * comes only from the member's organization role.
 */
export const SCOPED_RESOURCES = new Set<string>([
	"project",
	"environment",
	"service",
	"deployment",
	"domain",
	"envVars",
	"projectEnvVars",
	"environmentEnvVars",
	"volume",
	"backup",
	"volumeBackup",
	"schedule",
	"logs",
	"monitoring",
]);

/** A binding role that stands for the member's current organization role. */
export const ORG_ROLE = "@org";

const pick = (
	role: Partial<{ [R in Resource]: readonly Statements[R][number][] }>,
) => ac.newRole(role as never);

/**
 * Read-only access to what is in scope. No environment variables: they
 * routinely hold secrets.
 */
export const viewerRole = pick({
	project: [],
	environment: ["read"],
	service: ["read"],
	deployment: ["read"],
	domain: ["read"],
	volume: ["read"],
	backup: ["read"],
	volumeBackup: ["read"],
	schedule: ["read"],
	logs: ["read"],
	monitoring: ["read"],
	server: ["read"],
	tag: ["read"],
});

/**
 * Ships what is in scope: deploy, redeploy, start, stop, restart, cancel and
 * read logs. Nothing that creates, deletes or reconfigures, and no
 * environment variables or credentials.
 */
export const deployerRole = pick({
	project: [],
	environment: ["read"],
	service: ["read"],
	deployment: ["read", "create", "cancel"],
	domain: ["read"],
	volume: ["read"],
	backup: ["read"],
	volumeBackup: ["read"],
	schedule: ["read"],
	logs: ["read"],
	monitoring: ["read"],
	server: ["read"],
	tag: ["read"],
});

/** Builds and ships what is in scope; cannot delete the project or shell into hosts. */
export const developerRole = pick({
	environment: ["create", "read"],
	service: ["create", "read", "delete"],
	deployment: ["read", "create", "cancel"],
	domain: ["read", "create", "delete"],
	envVars: ["read", "write", "reveal"],
	projectEnvVars: ["read", "write", "reveal"],
	environmentEnvVars: ["read", "write", "reveal"],
	volume: ["read", "create", "delete"],
	backup: ["read", "create", "update", "restore"],
	volumeBackup: ["read", "create", "update", "restore"],
	schedule: ["read", "create", "update", "delete"],
	logs: ["read"],
	monitoring: ["read"],
	server: ["read"],
	gitProviders: ["read"],
	registry: ["read"],
	certificate: ["read"],
	destination: ["read"],
	notification: ["read"],
	tag: ["read"],
});

/** Full control of what is in scope, including deleting it. */
export const scopeAdminRole = pick({
	project: ["delete"],
	environment: ["create", "read", "delete"],
	service: ["create", "read", "delete"],
	deployment: ["read", "create", "cancel"],
	domain: ["read", "create", "delete"],
	envVars: ["read", "write", "reveal"],
	projectEnvVars: ["read", "write", "reveal"],
	environmentEnvVars: ["read", "write", "reveal"],
	volume: ["read", "create", "delete"],
	backup: ["read", "create", "update", "delete", "restore"],
	volumeBackup: ["read", "create", "update", "delete", "restore"],
	schedule: ["read", "create", "update", "delete"],
	logs: ["read"],
	monitoring: ["read"],
	server: ["read"],
	gitProviders: ["read"],
	registry: ["read"],
	certificate: ["read"],
	destination: ["read"],
	notification: ["read"],
	tag: ["read"],
});

/** What a member gets on a project they create. */
export const CREATOR_ROLE = "project-admin";

export const BINDING_ROLES = {
	viewer: { role: viewerRole, label: "Viewer" },
	deployer: { role: deployerRole, label: "Deployer" },
	developer: { role: developerRole, label: "Developer" },
	"project-admin": { role: scopeAdminRole, label: "Project admin" },
} as const;

const ORG_ROLES: Record<string, Role> = {
	owner: ownerRole,
	admin: adminRole,
	member: memberRole,
};

export const isBuiltinRoleName = (name: string) =>
	name in ORG_ROLES || name in BINDING_ROLES || name === ORG_ROLE;

/**
 * Resolves a role name. The organization's own custom role wins over a
 * built-in binding role of the same name: it may predate the built-in (a
 * custom "deployer" existed before Deployer shipped), and the legacy engine
 * resolves a member's role that way. With `orgRole`, the name is a member's
 * organization role, which is never a built-in binding role.
 */
export const loadRole = async (
	name: string,
	organizationId: string,
	opts: { orgRole?: boolean } = {},
): Promise<Role | null> => {
	if (ORG_ROLES[name]) return ORG_ROLES[name];
	const rows = await db.query.organizationRole.findMany({
		where: and(
			eq(organizationRole.organizationId, organizationId),
			eq(organizationRole.role, name),
		),
	});
	if (rows.length === 0) {
		if (!opts.orgRole && name in BINDING_ROLES) {
			return BINDING_ROLES[name as keyof typeof BINDING_ROLES].role;
		}
		return null;
	}
	const merged: Record<string, Set<string>> = {};
	for (const row of rows) {
		for (const [resource, actions] of Object.entries(
			JSON.parse(row.permission) as Record<string, string[]>,
		)) {
			merged[resource] ??= new Set();
			for (const action of actions) merged[resource].add(action);
		}
	}
	return ac.newRole(
		Object.fromEntries(
			Object.entries(merged).map(([r, a]) => [r, [...a]]),
		) as never,
	);
};

export const roleGrants = (role: Role, resource: string, action: string) =>
	role.authorize({ [resource]: [action] } as never).success;
