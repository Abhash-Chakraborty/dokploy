import { createTRPCRouter } from "../api/trpc";
import { abhashAccessRouter } from "./routers/abhash/access";
import { abhashAdoptRouter } from "./routers/abhash/adopt";
import { abhashAgentsRouter } from "./routers/abhash/agents";
import { abhashAnsibleRouter } from "./routers/abhash/ansible";
import { abhashAssistantRouter } from "./routers/abhash/assistant";
import { abhashAuditLogRouter } from "./routers/abhash/audit-log";
import { abhashBackupCryptRouter } from "./routers/abhash/backup-crypt";
import { abhashBackupsRouter } from "./routers/abhash/backups";
import { abhashBaselineRouter } from "./routers/abhash/baseline";
import { abhashBlueGreenRouter } from "./routers/abhash/blue-green";
import { abhashCiRouter } from "./routers/abhash/ci";
import { abhashCiRunsRouter } from "./routers/abhash/ci-runs";
import { abhashCleanupRouter } from "./routers/abhash/cleanup";
import { abhashCloudflareCacheRouter } from "./routers/abhash/cloudflare-cache";
import { abhashComposeHelpRouter } from "./routers/abhash/compose-help";
import { abhashCustomRoleRouter } from "./routers/abhash/custom-role";
import { abhashDeploysRouter } from "./routers/abhash/deploys";
import { abhashDevopsRouter } from "./routers/abhash/devops";
import { abhashDnsRouter } from "./routers/abhash/dns";
import { abhashEnginesRouter } from "./routers/abhash/engines";
import { abhashEnvToolsRouter } from "./routers/abhash/env-tools";
import { abhashFirewallRouter } from "./routers/abhash/firewall";
import { abhashFleetRouter } from "./routers/abhash/fleet";
import { abhashForwardAuthRouter } from "./routers/abhash/forward-auth";
import { abhashGithubHubRouter } from "./routers/abhash/github-hub";
import { abhashHardcodedKeysRouter } from "./routers/abhash/hardcoded-keys";
import { abhashHostAccessRouter } from "./routers/abhash/host-access";
import { abhashInboxRouter } from "./routers/abhash/inbox";
import { abhashJobsRouter } from "./routers/abhash/jobs";
import { abhashLicenseKeyRouter } from "./routers/abhash/license-key";
import { abhashLiveRouter } from "./routers/abhash/live";
import { abhashLocalTerminalRouter } from "./routers/abhash/local-terminal";
import { abhashLogsRouter } from "./routers/abhash/logs";
import { abhashMeshRouter } from "./routers/abhash/mesh";
import { abhashMiddlewaresRouter } from "./routers/abhash/middlewares";
import { abhashNotificationRulesRouter } from "./routers/abhash/notification-rules";
import { abhashPlatformDefaultsRouter } from "./routers/abhash/platform-defaults";
import { abhashPreviewsRouter } from "./routers/abhash/previews";
import { abhashRecoveryRouter } from "./routers/abhash/recovery";
import { abhashRenameRouter } from "./routers/abhash/rename";
import { abhashRequestsRouter } from "./routers/abhash/requests";
import { abhashResourceLimitsRouter } from "./routers/abhash/resource-limits";
import { abhashScaleRouter } from "./routers/abhash/scale";
import { abhashScimRouter } from "./routers/abhash/scim";
import { abhashSecretMirrorRouter } from "./routers/abhash/secret-mirror";
import { abhashSecretsRouter } from "./routers/abhash/secrets";
import { abhashSecureNetworkRouter } from "./routers/abhash/secure-network";
import { abhashSecurityRouter } from "./routers/abhash/security";
import { abhashServiceScopeRouter } from "./routers/abhash/service-scope";
import { abhashSsoRouter } from "./routers/abhash/sso";
import { abhashUpkeepRouter } from "./routers/abhash/upkeep";
import { abhashVaultRouter } from "./routers/abhash/vault";
import { abhashWhitelabelingRouter } from "./routers/abhash/whitelabeling";
import { adminRouter } from "./routers/admin";
import { aiRouter } from "./routers/ai";
import { applicationRouter } from "./routers/application";
import { azureDevopsRouter } from "./routers/azure-devops";
import { backupRouter } from "./routers/backup";
import { bitbucketRouter } from "./routers/bitbucket";
import { certificateRouter } from "./routers/certificate";
import { cloudflareTunnelRouter } from "./routers/cloudflare-tunnel";
import { clusterRouter } from "./routers/cluster";
import { composeRouter } from "./routers/compose";
import { deploymentRouter } from "./routers/deployment";
import { destinationRouter } from "./routers/destination";
import { dnsProviderRouter } from "./routers/dns-provider";
import { dockerRouter } from "./routers/docker";
import { dockerDiskUsageRouter } from "./routers/docker-disk-usage";
import { dockerImageRouter } from "./routers/docker-image";
import { dockerVolumeRouter } from "./routers/docker-volume";
import { domainRouter } from "./routers/domain";
import { environmentRouter } from "./routers/environment";
import { gitProviderRouter } from "./routers/git-provider";
import { giteaRouter } from "./routers/gitea";
import { githubRouter } from "./routers/github";
import { gitlabRouter } from "./routers/gitlab";
import { libsqlRouter } from "./routers/libsql";
import { logDrainRouter } from "./routers/log-drain";
import { mariadbRouter } from "./routers/mariadb";
import { mcpRouter } from "./routers/mcp";
import { mongoRouter } from "./routers/mongo";
import { mountRouter } from "./routers/mount";
import { mysqlRouter } from "./routers/mysql";
import { networkRouter } from "./routers/network";
import { notificationRouter } from "./routers/notification";
import { organizationRouter } from "./routers/organization";
import { overviewRouter } from "./routers/overview";
import { ownershipTransferRouter } from "./routers/ownership-transfer";
import { patchRouter } from "./routers/patch";
import { portRouter } from "./routers/port";
import { postgresRouter } from "./routers/postgres";
import { previewDeploymentRouter } from "./routers/preview-deployment";
import { projectRouter } from "./routers/project";
import { projectExportImportRouter } from "./routers/project-export-import";
import { redirectsRouter } from "./routers/redirects";
import { redisRouter } from "./routers/redis";
import { registryRouter } from "./routers/registry";
import { rollbackRouter } from "./routers/rollbacks";
import { sandboxRouter } from "./routers/sandbox";
import { scheduleRouter } from "./routers/schedule";
import { securityRouter } from "./routers/security";
import { sensitiveActionRouter } from "./routers/sensitive-action";
import { serverRouter } from "./routers/server";
import { serverSecurityRouter } from "./routers/server-security";
import { settingsRouter } from "./routers/settings";
import { sshRouter } from "./routers/ssh-key";
import { stripeRouter } from "./routers/stripe";
import { swarmRouter } from "./routers/swarm";
import { tagRouter } from "./routers/tag";
import { telemetryProviderRouter } from "./routers/telemetry-provider";
import { transferRouter } from "./routers/transfer";
import { userRouter } from "./routers/user";
import { vaultProviderRouter } from "./routers/vault-provider";
import { volumeBackupsRouter } from "./routers/volume-backups";
/**
 * This is the primary router for your server.
 *
 * All routers added in /api/routers should be manually added here.
 */

export const appRouter = createTRPCRouter({
	admin: adminRouter,
	application: applicationRouter,
	backup: backupRouter,
	bitbucket: bitbucketRouter,
	network: networkRouter,
	certificates: certificateRouter,
	cluster: clusterRouter,
	compose: composeRouter,
	deployment: deploymentRouter,
	destination: destinationRouter,
	dnsProvider: dnsProviderRouter,
	docker: dockerRouter,
	dockerDiskUsage: dockerDiskUsageRouter,
	dockerImage: dockerImageRouter,
	dockerVolume: dockerVolumeRouter,
	domain: domainRouter,
	gitea: giteaRouter,
	azureDevops: azureDevopsRouter,
	gitProvider: gitProviderRouter,
	github: githubRouter,
	gitlab: gitlabRouter,
	libsql: libsqlRouter,
	telemetryProvider: telemetryProviderRouter,
	mariadb: mariadbRouter,
	mcp: mcpRouter,
	mongo: mongoRouter,
	mounts: mountRouter,
	mysql: mysqlRouter,
	notification: notificationRouter,
	port: portRouter,
	postgres: postgresRouter,
	previewDeployment: previewDeploymentRouter,
	project: projectRouter,
	redirects: redirectsRouter,
	redis: redisRouter,
	registry: registryRouter,
	security: securityRouter,
	server: serverRouter,
	serverSecurity: serverSecurityRouter,
	settings: settingsRouter,
	sshKey: sshRouter,
	stripe: stripeRouter,
	swarm: swarmRouter,
	user: userRouter,
	vaultProvider: vaultProviderRouter,
	ai: aiRouter,
	organization: organizationRouter,
	licenseKey: abhashLicenseKeyRouter,
	backupCrypt: abhashBackupCryptRouter,
	localTerminal: abhashLocalTerminalRouter,
	abhashLogs: abhashLogsRouter,
	accessLog: abhashRequestsRouter,
	githubHub: abhashGithubHubRouter,
	hardcodedKeys: abhashHardcodedKeysRouter,
	cloudflareCache: abhashCloudflareCacheRouter,
	dnsSetup: abhashDnsRouter,
	platformDefaults: abhashPlatformDefaultsRouter,
	ci: abhashCiRouter,
	ciRuns: abhashCiRunsRouter,
	cleanup: abhashCleanupRouter,
	upkeep: abhashUpkeepRouter,
	serviceScope: abhashServiceScopeRouter,
	secureNetwork: abhashSecureNetworkRouter,
	securityCenter: abhashSecurityRouter,
	notificationRules: abhashNotificationRulesRouter,
	hostAccess: abhashHostAccessRouter,
	live: abhashLiveRouter,
	// SSO, SCIM and forward-auth are unmounted in this fork: their UI was
	// removed, so leaving them routable exposed API surface nothing could
	// reach. The router files stay in the tree to keep upstream merges clean —
	// re-add the three lines here to turn the feature back on.
	logDrain: logDrainRouter,
	cloudflareTunnel: cloudflareTunnelRouter,
	whitelabeling: abhashWhitelabelingRouter,
	customRole: abhashCustomRoleRouter,
	resourceLimitProfile: abhashResourceLimitsRouter,
	devops: abhashDevopsRouter,
	inbox: abhashInboxRouter,
	secrets: abhashSecretsRouter,
	envTools: abhashEnvToolsRouter,
	access: abhashAccessRouter,
	abhashSso: abhashSsoRouter,
	abhashScim: abhashScimRouter,
	forwardAuth: abhashForwardAuthRouter,
	auditLog: abhashAuditLogRouter,
	abhashJobs: abhashJobsRouter,
	assistant: abhashAssistantRouter,
	rename: abhashRenameRouter,
	scale: abhashScaleRouter,
	blueGreen: abhashBlueGreenRouter,
	deploys: abhashDeploysRouter,
	vault: abhashVaultRouter,
	secretMirror: abhashSecretMirrorRouter,
	recovery: abhashRecoveryRouter,
	agents: abhashAgentsRouter,
	ansible: abhashAnsibleRouter,
	fleet: abhashFleetRouter,
	mesh: abhashMeshRouter,
	previews: abhashPreviewsRouter,
	firewall: abhashFirewallRouter,
	baseline: abhashBaselineRouter,
	composeHelp: abhashComposeHelpRouter,
	abhashBackups: abhashBackupsRouter,
	engines: abhashEnginesRouter,
	middlewares: abhashMiddlewaresRouter,
	adopt: abhashAdoptRouter,
	ownershipTransfer: ownershipTransferRouter,
	sensitiveAction: sensitiveActionRouter,
	schedule: scheduleRouter,
	rollback: rollbackRouter,
	volumeBackups: volumeBackupsRouter,
	environment: environmentRouter,
	tag: tagRouter,
	patch: patchRouter,
	overview: overviewRouter,
	transfer: transferRouter,
	sandbox: sandboxRouter,
	projectExportImport: projectExportImportRouter,
});

// export type definition of API
export type AppRouter = typeof appRouter;
