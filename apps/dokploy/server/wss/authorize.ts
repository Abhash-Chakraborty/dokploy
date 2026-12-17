import type http from "node:http";
import { getAccessibleServerIds } from "@dokploy/server";
import { devopsDenialOverWss } from "@dokploy/server/services/abhash/devops";
import { rbacV2Enabled } from "@dokploy/server/services/abhash/rbac";
import {
	checkServiceAccess,
	checkServicePermissionAndAccess,
	findMemberByUserId,
	hasPermission,
} from "@dokploy/server/services/permission";

type WssUser = { id: string } | null | undefined;
type WssSession =
	| { id?: string | null; activeOrganizationId?: string | null }
	| null
	| undefined;

/**
 * Why a shell on a server, the host or an arbitrary container is refused, or
 * null when this person may open it: the owner, a DevOps mark or an approved
 * grant, confirmed recently, and never an API key.
 */
export const devopsShellDenial = async (
	user: WssUser,
	session: WssSession,
	req: http.IncomingMessage,
): Promise<string | null> => {
	if (!user || !session?.activeOrganizationId) return "Not authorized";
	return devopsDenialOverWss(
		{
			userId: user.id,
			organizationId: session.activeOrganizationId,
			sessionId: session.id ?? null,
			viaKey: !!req.headers["x-api-key"],
		},
		"shell",
	);
};

const buildCtx = (user: { id: string }, activeOrganizationId: string) => ({
	user: { id: user.id },
	session: { activeOrganizationId },
});

// Authorizes docker/container operations opened over a WebSocket (container
// terminal, container logs, container stats). Requires the docker permission
// (owner/admin, or a member explicitly granted canAccessToDocker) and, for a
// remote server, that the server is accessible to the caller. Previously these
// handlers only checked session + organization, so any member could reach a
// root shell / logs of any container.
export const canAccessDockerOverWss = async (
	user: WssUser,
	session: WssSession,
	serverId?: string | null,
	serviceId?: string | null,
	purpose: "read" | "shell" = "read",
): Promise<boolean> => {
	if (!user || !session?.activeOrganizationId) return false;

	const ctx = buildCtx(user, session.activeOrganizationId);

	// When the container belongs to a specific Dokploy service (opened from a
	// service page, so serviceId is present), access to that service is the
	// authoritative gate — matching the service tRPC endpoints (e.g.
	// application.readLogs, which check service access only). A member granted
	// the service can read its logs / open its terminal even without the broad
	// "docker" permission or explicit access to the server it runs on.
	if (serviceId) {
		try {
			await checkServiceAccess(ctx, serviceId, "read");
			// A shell in the container can read its environment, which a
			// Viewer or Deployer grant must not. The legacy engine never
			// separated the two.
			if (purpose === "shell" && (await rbacV2Enabled())) {
				await checkServicePermissionAndAccess(ctx, serviceId, {
					envVars: ["read"],
				});
			}
			return true;
		} catch {
			return false;
		}
	}

	// Generic Docker overview (no service context): mirror the docker tRPC router
	// — require the docker permission and access to the target server.
	if (!(await hasPermission(ctx, { docker: ["read"] }))) return false;

	if (serverId && serverId !== "local") {
		const accessible = await getAccessibleServerIds({
			userId: user.id,
			activeOrganizationId: session.activeOrganizationId,
		});
		if (!accessible.has(serverId)) return false;
	}

	return true;
};

// Whether a stats request for `appName` targets the service named
// `serviceAppName`. Applications and databases run as one swarm service named
// after the app; stack tasks are namespaced "<stack>_<service>". Compose
// container names are free-form, so the stats socket also filters compose and
// stack containers by their project/namespace label. `appType` comes from the
// URL, so any other value is rejected.
export const isServiceContainerName = (
	appName: string,
	appType: string,
	serviceAppName: string,
): boolean => {
	if (appType === "application") return appName === serviceAppName;
	if (appType === "stack") return appName.startsWith(`${serviceAppName}_`);
	return appType === "docker-compose";
};

// Authorizes the host/server SSH terminal opened over a WebSocket. The local
// host terminal is a root shell on the control-plane host, so it is restricted
// to owner/admin. A remote server terminal needs server access plus
// server.terminal.
export const canAccessTerminalOverWss = async (
	user: WssUser,
	session: WssSession,
	serverId?: string | null,
): Promise<boolean> => {
	if (!user || !session?.activeOrganizationId) return false;

	if (serverId && serverId !== "local") {
		const accessible = await getAccessibleServerIds({
			userId: user.id,
			activeOrganizationId: session.activeOrganizationId,
		});
		if (!accessible.has(serverId)) return false;

		return await hasPermission(buildCtx(user, session.activeOrganizationId), {
			server: ["terminal"],
		});
	}

	try {
		const member = await findMemberByUserId(
			user.id,
			session.activeOrganizationId,
		);
		return member?.role === "owner" || member?.role === "admin";
	} catch {
		return false;
	}
};

// CI runner containers hold a job's checkout and its Docker daemon, so a
// shell in one needs CI write (owner/admin), not just Docker read.
export const isCiContainerName = (containerId: string): boolean =>
	containerId.startsWith("dokploy-ci-");

export const canShellIntoCiContainerOverWss = async (
	user: WssUser,
	session: WssSession,
): Promise<boolean> => {
	if (!user || !session?.activeOrganizationId) return false;
	try {
		const member = await findMemberByUserId(
			user.id,
			session.activeOrganizationId,
		);
		return member?.role === "owner" || member?.role === "admin";
	} catch {
		return false;
	}
};
