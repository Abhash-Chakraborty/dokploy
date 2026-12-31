import type {
	AuditAction,
	AuditResourceType,
	AuditStatus,
} from "@dokploy/server/db/schema";
import { requestAuditFields } from "@dokploy/server/lib/audit-stream";
import { createAuditLog } from "@dokploy/server/services/abhash/audit-log";

export interface AuditCtx {
	user: { id: string; email: string; role: string };
	session: NonNullable<Parameters<typeof requestAuditFields>[1]> & {
		activeOrganizationId: string;
	};
	actor?: { type: string; id?: string; name?: string; keyId?: string };
	req?: Parameters<typeof requestAuditFields>[0] & {
		method?: string;
		url?: string;
	};
	auditRequestId?: string;
	auditPath?: string;
}

interface AuditEvent {
	action: AuditAction;
	resourceType: AuditResourceType;
	resourceId?: string;
	resourceName?: string;
	metadata?: Record<string, unknown>;
	status?: AuditStatus;
}

const headerValue = (
	value: string | string[] | undefined,
): string | undefined => {
	if (Array.isArray(value)) {
		return value[0];
	}
	return value;
};

const actorMetadata = (ctx: AuditCtx) =>
	!ctx.actor || ctx.actor.type === "user"
		? {}
		: {
				actorType: ctx.actor.type,
				actorId: ctx.actor.id,
				actorName: ctx.actor.name,
				apiKeyId: ctx.actor.keyId,
			};

const requestMetadata = (ctx: AuditCtx) => ({
	ipAddress:
		headerValue(ctx.req?.headers["x-forwarded-for"])?.split(",")[0]?.trim() ||
		headerValue(ctx.req?.headers["x-real-ip"]) ||
		null,
	userAgent: headerValue(ctx.req?.headers["user-agent"]) || null,
	method: ctx.req?.method || null,
	path: ctx.req?.url || null,
});

/**
 * Creates an audit log entry from a tRPC context.
 * Extracts userId, userEmail, userRole and organizationId automatically.
 *
 * Usage:
 *   await audit(ctx, { action: "create", resourceType: "project", resourceName: "my-app" });
 */
export const audit = (ctx: AuditCtx, event: AuditEvent) =>
	createAuditLog({
		organizationId: ctx.session.activeOrganizationId,
		userId: ctx.user.id,
		userEmail: ctx.user.email,
		userRole: ctx.user.role,
		requestId: ctx.auditRequestId,
		operation: ctx.auditPath,
		request: ctx.req && requestAuditFields(ctx.req, ctx.session, ctx.user),
		...event,
		metadata: {
			...requestMetadata(ctx),
			...actorMetadata(ctx),
			...(event.metadata ?? {}),
		},
	});

// Queries that return credentials, env vars, file contents or logs; every mutation is audited regardless.
export const SENSITIVE_QUERY_PATHS = new Set([
	"ai.one",
	"ai.getAll",
	"ai.getModels",
	"ai.getCustomProviders",
	"sshKey.one",
	"sshKey.all",
	"registry.one",
	"registry.all",
	"destination.one",
	"destination.all",
	"notification.one",
	"notification.all",
	"github.one",
	"gitlab.one",
	"gitea.one",
	"bitbucket.one",
	"dnsProvider.one",
	"vaultProvider.one",
	"vaultProvider.listSecretNames",
	"telemetryProvider.one",
	"certificates.one",
	"server.one",
	"server.withSSHKey",
	"application.one",
	"compose.one",
	"postgres.one",
	"mysql.one",
	"mariadb.one",
	"mongo.one",
	"redis.one",
	"libsql.one",
	"environment.one",
	"environment.byProjectId",
	"backup.one",
	"licenseKey.getEnterpriseSettings",
	"project.one",
	"docker.readContainerFile",
	"docker.getConfig",
	"dockerVolume.readVolumeFile",
	"mounts.readFileContent",
	"patch.readRepoFile",
	"sandbox.readFile",
	"application.readTraefikConfig",
	"application.readLogs",
	"compose.readLogs",
	"postgres.readLogs",
	"mysql.readLogs",
	"mariadb.readLogs",
	"mongo.readLogs",
	"redis.readLogs",
	"libsql.readLogs",
	"deployment.readLogs",
	"settings.readTraefikConfig",
	"settings.readWebServerTraefikConfig",
	"settings.readMiddlewareTraefikConfig",
	"settings.readTraefikFile",
	"settings.readTraefikEnv",
	"settings.readDirectories",
	"user.all",
	"user.one",
	"user.listSessions",
	"user.getUserByToken",
	"user.getMonitoringStatus",
	"organization.allInvitations",
	"auditLog.all",
	"auditLog.list",
	"cluster.addWorker",
	"cluster.addManager",
	"security.one",
	"mounts.one",
	"compose.getConvertedCompose",
	"schedule.one",
	"patch.one",
	"server.setupLog",
	"previewDeployment.one",
	"dockerImage.getImageConfig",
	"dockerVolume.getVolumeConfig",
	"secureNetwork.policy",
	"secureNetwork.version",
]);

export const shouldAuditProcedure = (
	path: string,
	type: string,
	errorCode?: string,
) =>
	type !== "query" ||
	errorCode === "UNAUTHORIZED" ||
	errorCode === "FORBIDDEN" ||
	SENSITIVE_QUERY_PATHS.has(path);
