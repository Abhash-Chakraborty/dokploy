import {
	MASK,
	restoreMaskedEnv,
} from "@dokploy/server/services/abhash/agents/redact";
import { findApplicationById } from "@dokploy/server/services/application";
import type { McpTool } from "./tools";

const str = (value: unknown, name: string) => {
	if (typeof value !== "string" || !value) {
		throw new Error(`\`${name}\` is required and must be a string`);
	}
	return value;
};

const optionalStr = (value: unknown) =>
	typeof value === "string" && value ? value : undefined;

const bool = (value: unknown, fallback: boolean) =>
	typeof value === "boolean" ? value : fallback;

const strings = (value: unknown, name: string) => {
	if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
		throw new Error(`\`${name}\` must be an array of strings`);
	}
	return value as string[];
};

/** The newest deployment's id; null when there is none, undefined when unknown. */
const latestDeploymentId = async (
	list: () => Promise<unknown>,
): Promise<string | null | undefined> => {
	try {
		const rows = await list();
		if (!Array.isArray(rows)) return undefined;
		const first = rows[0] as { deploymentId?: unknown } | undefined;
		return typeof first?.deploymentId === "string" ? first.deploymentId : null;
	} catch {
		return undefined;
	}
};

/**
 * Deploys are queued and the deployment row appears once a worker picks the
 * job up, so the new id is whatever shows up after the one seen before.
 */
const deployAndFindId = async (
	list: () => Promise<unknown>,
	deploy: () => Promise<unknown>,
) => {
	const before = await latestDeploymentId(list);
	await deploy();
	for (let attempt = 0; before !== undefined && attempt < 5; attempt++) {
		await new Promise((resolve) => setTimeout(resolve, 1_000));
		const latest = await latestDeploymentId(list);
		if (latest === undefined) break;
		if (latest && latest !== before)
			return {
				status: "running",
				deploymentId: latest,
				hint: "Follow it with wait_for_deployment.",
			};
	}
	return {
		status: "queued",
		deploymentId: null,
		hint: "It is waiting for a free worker. Find it with list_deployments.",
	};
};

/** How a queued job or a pending approval is reported back to the agent. */
const cleanupTarget = (value: unknown) => {
	const id = str(value, "serverId");
	return id === "dokploy" ? null : id;
};

const queued = (result: { jobId: string | null; approvalId: string | null }) =>
	result.approvalId
		? {
				status: "approval_required",
				approvalId: result.approvalId,
				hint: "A person must approve this. Poll wait_for_approval with this id.",
			}
		: { status: "running", jobId: result.jobId };

/**
 * The tools that change things. Everything goes through the same tRPC
 * caller as the dashboard, so an agent has exactly its key's permissions,
 * responses are stripped of credentials, and destructive work becomes an
 * approval when the key says so.
 */
export const ABHASH_TOOLS: McpTool[] = [
	{
		name: "deploy_application",
		description:
			"Deploy an application. Returns the new deploymentId once a worker starts it; follow it with wait_for_deployment.",
		needs: "deployment:create",
		annotations: { destructiveHint: false, idempotentHint: false },
		inputSchema: {
			type: "object",
			properties: {
				applicationId: {
					type: "string",
					description: "Application to deploy.",
				},
				noCache: {
					type: "boolean",
					description:
						"Build without the build cache. Slower; use when a cached layer is stale.",
				},
			},
			required: ["applicationId"],
		},
		run: async (caller, args) => {
			const applicationId = str(args.applicationId, "applicationId");
			return deployAndFindId(
				() => caller.deployment.all({ applicationId }),
				() =>
					caller.application.deploy({
						applicationId,
						...(args.noCache === true ? { noCache: true } : {}),
					}),
			);
		},
	},
	{
		name: "deploy_compose",
		description:
			"Deploy a compose stack. Returns the new deploymentId once a worker starts it; follow it with wait_for_deployment.",
		needs: "deployment:create",
		annotations: { destructiveHint: false, idempotentHint: false },
		inputSchema: {
			type: "object",
			properties: {
				composeId: { type: "string", description: "Stack to deploy." },
				noCache: {
					type: "boolean",
					description: "Build images without the build cache.",
				},
			},
			required: ["composeId"],
		},
		run: async (caller, args) => {
			const composeId = str(args.composeId, "composeId");
			return deployAndFindId(
				() => caller.deployment.allByCompose({ composeId }),
				() =>
					caller.compose.deploy({
						composeId,
						...(args.noCache === true ? { noCache: true } : {}),
					}),
			);
		},
	},
	{
		name: "rollback",
		description:
			"Roll an application back to an earlier deployment's image. The rollbackId is on deployments from list_deployments that kept one.",
		annotations: { destructiveHint: true, idempotentHint: false },
		inputSchema: {
			type: "object",
			properties: {
				rollbackId: {
					type: "string",
					description: "rollback.rollbackId of a past deployment.",
				},
			},
			required: ["rollbackId"],
		},
		run: async (caller, args) =>
			caller.rollback.rollback({
				rollbackId: str(args.rollbackId, "rollbackId"),
			}),
	},
	{
		name: "add_domain",
		description:
			"Route a hostname to an application or a compose service. HTTPS uses a Let's Encrypt certificate. Compose stacks also need serviceName, the service in the compose file.",
		needs: "domain:create",
		annotations: { destructiveHint: false, idempotentHint: false },
		inputSchema: {
			type: "object",
			properties: {
				applicationId: {
					type: "string",
					description: "Application to route to. Or pass composeId.",
				},
				composeId: { type: "string", description: "Stack to route to." },
				serviceName: {
					type: "string",
					description: "Compose service to route to. Compose only.",
				},
				host: {
					type: "string",
					description: "Hostname, e.g. app.example.com.",
				},
				port: {
					type: "number",
					description: "Port the container listens on. Defaults to 3000.",
				},
				https: {
					type: "boolean",
					description: "Serve over HTTPS. Defaults to true.",
				},
				path: { type: "string", description: "Path prefix. Defaults to /." },
			},
			required: ["host"],
		},
		run: async (caller, args) => {
			const applicationId = optionalStr(args.applicationId);
			const composeId = applicationId ? undefined : optionalStr(args.composeId);
			if (!applicationId && !composeId)
				throw new Error("Pass applicationId or composeId");
			const https = bool(args.https, true);
			const port =
				typeof args.port === "number" && Number.isInteger(args.port)
					? args.port
					: 3000;
			const domain = await caller.domain.create({
				host: str(args.host, "host"),
				port,
				path: optionalStr(args.path) ?? "/",
				https,
				certificateType: https ? "letsencrypt" : "none",
				customCertResolver: "",
				...(applicationId
					? { applicationId, domainType: "application" as const }
					: {
							composeId,
							domainType: "compose" as const,
							serviceName: str(args.serviceName, "serviceName"),
						}),
			});
			return {
				domainId: domain.domainId,
				host: domain.host,
				url: `${https ? "https" : "http"}://${domain.host}${domain.path ?? ""}`,
				...(composeId
					? { hint: "Redeploy the stack with deploy_compose to apply it." }
					: {}),
			};
		},
	},
	{
		name: "set_environment_variables",
		description:
			"Replace an application's environment variables. Use ${{secret.NAME}} to reference a vault secret instead of writing a value; values you write are stored encrypted and never readable by an agent.",
		needs: "envVars:write",
		annotations: { destructiveHint: true, idempotentHint: true },
		inputSchema: {
			type: "object",
			properties: {
				applicationId: { type: "string" },
				env: {
					type: "string",
					description: "The whole KEY=value block, one per line.",
				},
			},
			required: ["applicationId", "env"],
		},
		run: async (caller, args) => {
			const applicationId = str(args.applicationId, "applicationId");
			const env = str(args.env, "env");
			// The caller checks access first. The stored row is read directly
			// because the caller's copy is masked, and writing masks or nulls
			// back would wipe build secrets and masked variables. None of it is
			// returned.
			await caller.application.one({ applicationId });
			const current = await findApplicationById(applicationId);
			return caller.application.saveEnvironment({
				applicationId,
				env: env.includes(MASK) ? restoreMaskedEnv(env, current.env) : env,
				buildArgs: current.buildArgs,
				buildSecrets: current.buildSecrets,
				createEnvFile: current.createEnvFile,
			} as never);
		},
	},
	{
		name: "list_secrets",
		description:
			"List the vault secrets this key can use: names, descriptions and scope. Values are never returned to an agent; reference them as ${{secret.NAME}}.",
		annotations: { readOnlyHint: true },
		inputSchema: { type: "object", properties: {} },
		run: async (caller) => {
			const secrets = await caller.vault.list();
			return secrets.map((secret) => ({
				name: secret.name,
				description: secret.description,
				scope: secret.scopeLabel,
				lastUsedAt: secret.lastUsedAt,
			}));
		},
	},
	{
		name: "create_secret",
		description:
			"Put a new secret in the vault. Write-only: neither you nor anyone but the owner can read it back.",
		annotations: { destructiveHint: false, idempotentHint: false },
		inputSchema: {
			type: "object",
			properties: {
				name: { type: "string", description: "UPPER_SNAKE_CASE." },
				value: { type: "string" },
				description: { type: "string" },
				scopeType: {
					type: "string",
					enum: ["organization", "project", "environment"],
				},
				scopeId: { type: "string" },
			},
			required: ["name", "value"],
		},
		run: async (caller, args) => {
			const value = str(args.value, "value");
			if (value.includes(MASK)) {
				throw new Error(
					"That value is a mask, not a secret. Ask the user for the real value.",
				);
			}
			return caller.vault.create({
				name: str(args.name, "name"),
				value,
				description: optionalStr(args.description) ?? "",
				tags: [],
				expiresAt: null,
				rotateEveryDays: null,
				scopeType:
					(optionalStr(args.scopeType) as "organization") ?? "organization",
				scopeId: optionalStr(args.scopeId),
			});
		},
	},
	{
		name: "list_jobs",
		description:
			"Background jobs, newest first: fleet commands, backups, drills, firewall applies and Ansible runs.",
		annotations: { readOnlyHint: true },
		inputSchema: {
			type: "object",
			properties: {
				status: {
					type: "array",
					items: { type: "string" },
					description: "queued, running, succeeded, failed, cancelled.",
				},
				limit: { type: "number" },
			},
		},
		run: async (caller, args) =>
			caller.abhashJobs.list({
				status: Array.isArray(args.status)
					? (args.status as ("queued" | "running")[])
					: undefined,
				limit: typeof args.limit === "number" ? args.limit : 20,
			}),
	},
	{
		name: "get_job",
		description: "One job with its status, result and error.",
		annotations: { readOnlyHint: true },
		inputSchema: {
			type: "object",
			properties: { id: { type: "string" } },
			required: ["id"],
		},
		run: async (caller, args) =>
			caller.abhashJobs.get({ id: str(args.id, "id") }),
	},
	{
		name: "get_job_log",
		description: "A job's log from an offset, for following a long run.",
		annotations: { readOnlyHint: true },
		inputSchema: {
			type: "object",
			properties: { id: { type: "string" }, offset: { type: "number" } },
			required: ["id"],
		},
		run: async (caller, args) =>
			caller.abhashJobs.log({
				id: str(args.id, "id"),
				offset: typeof args.offset === "number" ? args.offset : 0,
			}),
	},
	{
		name: "wait_for_approval",
		description:
			"Waits (up to 60 seconds) for a person to decide a pending approval, and reports the outcome. Poll again while it is still pending.",
		annotations: { readOnlyHint: true },
		inputSchema: {
			type: "object",
			properties: { approvalId: { type: "string" } },
			required: ["approvalId"],
		},
		run: async (caller, args) => {
			const id = str(args.approvalId, "approvalId");
			const deadline = Date.now() + 60_000;
			let approval = await caller.agents.approvals.get({ id });
			while (approval.status === "pending" && Date.now() < deadline) {
				await new Promise((resolve) => setTimeout(resolve, 2_000));
				approval = await caller.agents.approvals.get({ id });
			}
			return {
				status: approval.status,
				jobId: approval.jobId,
				reason: approval.reason,
			};
		},
	},
	{
		name: "list_fleet",
		description:
			"Every server with its health, facts, tags and firewall state.",
		annotations: { readOnlyHint: true },
		inputSchema: { type: "object", properties: {} },
		run: async (caller) => caller.fleet.list(),
	},
	{
		name: "get_cleanup_report",
		description:
			'Disk cleanups on a server, newest first: what started each (schedule, pressure or manual), bytes freed per category and disk use before and after, plus the cleanup-on-pressure setting. Pass "dokploy" as serverId for the Dokploy server.',
		annotations: { readOnlyHint: true },
		inputSchema: {
			type: "object",
			properties: {
				serverId: { type: "string", description: 'Server id, or "dokploy".' },
			},
			required: ["serverId"],
		},
		run: async (caller, args) =>
			caller.cleanup.history({ serverId: cleanupTarget(args.serverId) }),
	},
	{
		name: "preview_cleanup",
		description:
			'What a cleanup would remove on a server right now, by category, without removing anything. Also lists volumes of deleted services, which a cleanup never removes. Pass "dokploy" as serverId for the Dokploy server.',
		annotations: { readOnlyHint: true },
		inputSchema: {
			type: "object",
			properties: {
				serverId: { type: "string", description: 'Server id, or "dokploy".' },
			},
			required: ["serverId"],
		},
		run: async (caller, args) => {
			const serverId = cleanupTarget(args.serverId);
			const [preview, orphanVolumes] = await Promise.all([
				caller.cleanup.preview({ serverId }),
				caller.cleanup.orphanVolumes({ serverId }),
			]);
			return { ...preview, orphanVolumes };
		},
	},
	{
		name: "run_cleanup",
		description:
			'Clean a server now: build cache, unused images older than a day, finished CI containers, CI caches while the disk is over its threshold, and old deployment logs. Never removes other volumes or stops anything running. Destructive: this usually needs a person\'s approval, and the reply tells you which. Pass "dokploy" as serverId for the Dokploy server.',
		annotations: { destructiveHint: true, idempotentHint: false },
		inputSchema: {
			type: "object",
			properties: {
				serverId: { type: "string", description: 'Server id, or "dokploy".' },
			},
			required: ["serverId"],
		},
		run: async (caller, args) => {
			const result = await caller.cleanup.run({
				serverId: cleanupTarget(args.serverId),
			});
			return queued(result);
		},
	},
	{
		name: "run_on_servers",
		description:
			"Run a shell command on one or more servers. Destructive: this usually needs a person's approval, and the reply tells you which.",
		annotations: { destructiveHint: true, idempotentHint: false },
		inputSchema: {
			type: "object",
			properties: {
				serverIds: { type: "array", items: { type: "string" } },
				command: { type: "string" },
				mode: { type: "string", enum: ["parallel", "rolling", "serial"] },
				stopOnFailure: { type: "boolean" },
			},
			required: ["serverIds", "command"],
		},
		run: async (caller, args) =>
			queued(
				await caller.fleet.run({
					action: "exec",
					serverIds: strings(args.serverIds, "serverIds"),
					command: str(args.command, "command"),
					mode: (optionalStr(args.mode) as "rolling") ?? "rolling",
					batchSize: 5,
					stopOnFailure: bool(args.stopOnFailure, true),
				}),
			),
	},
	{
		name: "move_all_services",
		description:
			"Move every application, compose stack and database off a server to another one, one at a time, with their volumes. Pass dokploy as targetServerId for the Dokploy server. Destructive: this usually needs a person's approval, and the reply tells you which. Follow it with get_job; its result lists each service's state.",
		annotations: { destructiveHint: true, idempotentHint: false },
		inputSchema: {
			type: "object",
			properties: {
				serverId: { type: "string", description: "Server to empty." },
				targetServerId: {
					type: "string",
					description:
						'Server to move to, or "dokploy" for the Dokploy server.',
				},
				serviceIds: {
					type: "array",
					items: { type: "string" },
					description: "Only these services. Defaults to all of them.",
				},
				removeSourceData: {
					type: "boolean",
					description:
						"Delete volumes on the old server after each move. Defaults to false.",
				},
			},
			required: ["serverId", "targetServerId"],
		},
		run: async (caller, args) => {
			const serverId = str(args.serverId, "serverId");
			const only = Array.isArray(args.serviceIds)
				? new Set(strings(args.serviceIds, "serviceIds"))
				: null;
			const services = (await caller.server.getServices({ serverId }))
				.filter((service) => !only || only.has(service.id))
				.map((service) => ({
					serviceType: service.type,
					serviceId: service.id,
				}));
			if (services.length === 0)
				return {
					status: "nothing_to_move",
					hint: "The server runs no services.",
				};
			return queued(
				await caller.fleet.evacuate({
					serverId,
					targetServerId:
						str(args.targetServerId, "targetServerId") === "dokploy"
							? null
							: (args.targetServerId as string),
					removeSourceData: bool(args.removeSourceData, false),
					services,
				}),
			);
		},
	},
	{
		name: "plan_firewall",
		description:
			"The firewall rules that would be applied to a server, and why each one is there. This is the dry run for apply_firewall.",
		annotations: { readOnlyHint: true },
		inputSchema: {
			type: "object",
			properties: { serverId: { type: "string" } },
			required: ["serverId"],
		},
		run: async (caller, args) =>
			caller.firewall.plan({ serverId: str(args.serverId, "serverId") }),
	},
	{
		name: "apply_firewall",
		description:
			"Apply the firewall to servers. Refused if it would cut Dokploy's own access, and the server rolls back on its own if it cannot be reached afterwards.",
		annotations: { destructiveHint: true, idempotentHint: true },
		inputSchema: {
			type: "object",
			properties: { serverIds: { type: "array", items: { type: "string" } } },
			required: ["serverIds"],
		},
		run: async (caller, args) =>
			queued(
				await caller.firewall.applyNow({
					serverIds: strings(args.serverIds, "serverIds"),
				}),
			),
	},
	{
		name: "plan_security_baseline",
		description:
			"What the security baseline would do on a server (or `host` for the machine Dokploy runs on): the pieces that run, the firewall rules and the ports kept open. Changes nothing.",
		annotations: { readOnlyHint: true },
		inputSchema: {
			type: "object",
			properties: {
				target: {
					type: "string",
					description: "A serverId, or `host`.",
				},
			},
			required: ["target"],
		},
		run: async (caller, args) =>
			caller.baseline.plan({ target: str(args.target, "target") }),
	},
	{
		name: "apply_security_baseline",
		description:
			"Apply the security baseline: firewall, SSH key login, fail2ban, automatic security updates and kernel network settings. Ports in use the first time stay open. Firewall and SSH changes roll back on their own if the server can't be reached afterwards.",
		annotations: { destructiveHint: true, idempotentHint: true },
		inputSchema: {
			type: "object",
			properties: {
				targets: {
					type: "array",
					items: { type: "string" },
					description: "serverIds, or `host`.",
				},
				pieces: {
					type: "array",
					items: {
						type: "string",
						enum: ["firewall", "ssh", "fail2ban", "updates", "sysctl"],
					},
					description: "Only these pieces. Leave out for all of them.",
				},
			},
			required: ["targets"],
		},
		run: async (caller, args) =>
			queued(
				await caller.baseline.applyNow({
					targets: strings(args.targets, "targets"),
					...(args.pieces !== undefined
						? {
								pieces: strings(args.pieces, "pieces") as (
									| "firewall"
									| "ssh"
									| "fail2ban"
									| "updates"
									| "sysctl"
								)[],
							}
						: {}),
				}),
			),
	},
	{
		name: "list_open_ports",
		description:
			"Ports open to the internet because the security baseline kept them (they were in use when it first ran), and databases opened to the internet on purpose.",
		annotations: { readOnlyHint: true },
		inputSchema: { type: "object", properties: {} },
		run: async (caller) => caller.baseline.openPorts(),
	},
	{
		name: "set_open_port",
		description:
			"Narrow a kept port to the mesh, close it, or open it again. Applies the firewall to that server.",
		annotations: { destructiveHint: true, idempotentHint: true },
		inputSchema: {
			type: "object",
			properties: {
				target: { type: "string", description: "A serverId, or `host`." },
				protocol: { type: "string", enum: ["tcp", "udp"] },
				port: { type: "number" },
				scope: { type: "string", enum: ["any", "mesh", "closed"] },
			},
			required: ["target", "protocol", "port", "scope"],
		},
		run: async (caller, args) => {
			const protocol = str(args.protocol, "protocol");
			const scope = str(args.scope, "scope");
			if (protocol !== "tcp" && protocol !== "udp") {
				throw new Error("`protocol` must be tcp or udp");
			}
			if (scope !== "any" && scope !== "mesh" && scope !== "closed") {
				throw new Error("`scope` must be any, mesh or closed");
			}
			if (typeof args.port !== "number") {
				throw new Error("`port` is required and must be a number");
			}
			return queued(
				await caller.baseline.setPort({
					target: str(args.target, "target"),
					protocol,
					port: args.port,
					scope,
				}),
			);
		},
	},
	{
		name: "mesh_status",
		description:
			"The secure network: the active provider and which servers are on it.",
		annotations: { readOnlyHint: true },
		inputSchema: { type: "object", properties: {} },
		run: async (caller) => caller.mesh.list(),
	},
	{
		name: "backup_health",
		description:
			"Every backup with its age, whether it is out of date, and what the last restore drill found.",
		annotations: { readOnlyHint: true },
		inputSchema: { type: "object", properties: {} },
		run: async (caller) => {
			const overview = await caller.abhashBackups.overview();
			return overview.policies.map((policy) => ({
				id: policy.id,
				name: policy.name,
				target: `${policy.targetKind}:${policy.target}`,
				stale: policy.stale,
				ageHours: policy.ageHours,
				lastStatus: policy.lastRun?.status ?? null,
				lastError: policy.lastRun?.error ?? null,
				lastDrill: policy.lastDrill
					? {
							status: policy.lastDrill.status,
							rtoSeconds: policy.lastDrill.rtoSeconds,
						}
					: null,
				wal: policy.walEnabled
					? {
							lastShippedAt: policy.walStatus?.lastShippedAt ?? null,
							lastArchivedAt: policy.walStatus?.lastArchivedAt ?? null,
							pendingSegments: policy.walStatus?.pendingSegments ?? 0,
							problem: policy.walStatus?.problem ?? null,
						}
					: null,
			}));
		},
	},
	{
		name: "recovery_window",
		description:
			"For a Postgres backup with WAL archiving: the earliest and latest moment it can be recovered to.",
		annotations: { readOnlyHint: true },
		inputSchema: {
			type: "object",
			properties: { policyId: { type: "string" } },
			required: ["policyId"],
		},
		run: async (caller, args) =>
			caller.abhashBackups.recoveryWindow({
				policyId: str(args.policyId, "policyId"),
			}),
	},
	{
		name: "recover_to_point_in_time",
		description:
			"Rebuild a Postgres database as it was at one moment, from its base backup and archived WAL. By default the result is a verified copy in a new volume and the live database is not touched. With replaceService the copy is swapped in for the live database (the old data is kept in a volume); that needs a person's approval.",
		annotations: { destructiveHint: true, idempotentHint: false },
		inputSchema: {
			type: "object",
			properties: {
				policyId: { type: "string" },
				targetTime: {
					type: "string",
					description:
						"ISO 8601 with offset, e.g. 2026-09-20T05:51:56Z. Omit for the latest moment.",
				},
				replaceService: { type: "boolean", default: false },
			},
			required: ["policyId"],
		},
		run: async (caller, args) =>
			queued(
				await caller.abhashBackups.recover({
					policyId: str(args.policyId, "policyId"),
					targetTime: optionalStr(args.targetTime) ?? null,
					replaceService: bool(args.replaceService, false),
				}),
			),
	},
	{
		name: "run_backup",
		description: "Back up now, outside the schedule.",
		annotations: { destructiveHint: false, idempotentHint: false },
		inputSchema: {
			type: "object",
			properties: { policyId: { type: "string" } },
			required: ["policyId"],
		},
		run: async (caller, args) =>
			queued(
				await caller.abhashBackups.runNow({
					policyId: str(args.policyId, "policyId"),
				}),
			),
	},
	{
		name: "run_restore_drill",
		description:
			"Restore the latest snapshot into an isolated copy and check it. This is how you prove a backup would actually restore.",
		annotations: { destructiveHint: false, idempotentHint: false },
		inputSchema: {
			type: "object",
			properties: { drillPolicyId: { type: "string" } },
			required: ["drillPolicyId"],
		},
		run: async (caller, args) =>
			queued(
				await caller.abhashBackups.runDrill({
					drillPolicyId: str(args.drillPolicyId, "drillPolicyId"),
				}),
			),
	},
	{
		name: "list_playbooks",
		description: "The Ansible runs that are set up, with their targets.",
		annotations: { readOnlyHint: true },
		inputSchema: { type: "object", properties: {} },
		run: async (caller) => caller.ansible.templates(),
	},
	{
		name: "run_playbook",
		description:
			"Run a playbook. Check mode (the default) changes nothing and needs no approval; an apply usually does.",
		annotations: { destructiveHint: true, idempotentHint: true },
		inputSchema: {
			type: "object",
			properties: {
				id: { type: "string" },
				checkMode: { type: "boolean" },
			},
			required: ["id"],
		},
		run: async (caller, args) =>
			queued(
				await caller.ansible.run({
					id: str(args.id, "id"),
					checkMode: bool(args.checkMode, true),
					limit: null,
				}),
			),
	},
	{
		name: "list_unmanaged_containers",
		description:
			"Containers and compose projects on a server that Dokploy did not create, with their image, ports, volumes and state. Env values are never returned, only how many there are. Imports already made show under imports.",
		annotations: { readOnlyHint: true },
		inputSchema: {
			type: "object",
			properties: {
				serverId: {
					type: "string",
					description: "Leave out for the Dokploy host.",
				},
			},
		},
		run: async (caller, args) =>
			caller.adopt.list({ serverId: optionalStr(args.serverId) }),
	},
	{
		name: "import_container",
		description:
			"Create a Dokploy service from a compose project or a standalone container that Dokploy did not create. It reuses the same volumes and stops or deploys nothing; call switch_over_import next. The adopt.preview endpoint shows what it would create.",
		annotations: { destructiveHint: false, idempotentHint: false },
		inputSchema: {
			type: "object",
			properties: {
				serverId: {
					type: "string",
					description: "Leave out for the Dokploy host.",
				},
				kind: { type: "string", enum: ["compose", "container"] },
				name: {
					type: "string",
					description: "The compose project name, or the container id.",
				},
				projectId: { type: "string" },
				environmentId: { type: "string" },
			},
			required: ["kind", "name", "projectId", "environmentId"],
		},
		run: async (caller, args) =>
			caller.adopt.import({
				serverId: optionalStr(args.serverId),
				kind: str(args.kind, "kind") as "compose" | "container",
				name: str(args.name, "name"),
				projectId: str(args.projectId, "projectId"),
				environmentId: str(args.environmentId, "environmentId"),
			}),
	},
	{
		name: "switch_over_import",
		description:
			"Stop the original containers of an import and deploy the Dokploy copy on the same volumes. If the deploy fails the originals start again. The originals are stopped, not removed.",
		annotations: { destructiveHint: true, idempotentHint: false },
		inputSchema: {
			type: "object",
			properties: {
				importId: {
					type: "string",
					description: "importId from import_container.",
				},
			},
			required: ["importId"],
		},
		run: async (caller, args) =>
			caller.adopt.switchOver({ importId: str(args.importId, "importId") }),
	},
	{
		name: "network_devices",
		description:
			"Devices on the secure network (NetBird, Tailscale or Headscale): status, address, OS, client version, groups or tags, and whether each waits for approval.",
		annotations: { readOnlyHint: true },
		inputSchema: { type: "object", properties: {} },
		run: async (caller) => caller.secureNetwork.devices(),
	},
	{
		name: "network_rules",
		description:
			"Every access rule on the secure network as who, what and ports, on or off. Rules marked managed belong to Dokploy.",
		annotations: { readOnlyHint: true },
		inputSchema: { type: "object", properties: {} },
		run: async (caller) => caller.secureNetwork.rules(),
	},
	{
		name: "network_policy",
		description:
			"The secure network's policy file as text (Tailscale or Headscale HuJSON, or Dokploy's network.json for NetBird) with its version, which apply_network_policy needs.",
		annotations: { readOnlyHint: true },
		inputSchema: { type: "object", properties: {} },
		run: async (caller) => caller.secureNetwork.policy(),
	},
	{
		name: "network_policy_history",
		description:
			"Versions of the policy file Dokploy has seen, newest first, with where each came from: dokploy, provider (changed in its dashboard) or repo.",
		annotations: { readOnlyHint: true },
		inputSchema: { type: "object", properties: {} },
		run: async (caller) => caller.secureNetwork.history(),
	},
	{
		name: "apply_network_policy",
		description:
			"Replace the secure network's policy file. It is validated first, refused if it changes Dokploy's own entries or cuts Dokploy's SSH path, and refused if someone changed it since `version` was read. Read it with network_policy first.",
		annotations: { destructiveHint: true, idempotentHint: false },
		inputSchema: {
			type: "object",
			properties: {
				content: { type: "string" },
				version: {
					type: "string",
					description: "version from network_policy.",
				},
				note: { type: "string", description: "Why, for the history." },
			},
			required: ["content", "version"],
		},
		run: async (caller, args) =>
			caller.secureNetwork.applyPolicy({
				content: str(args.content, "content"),
				version: str(args.version, "version"),
				note: optionalStr(args.note),
			}),
	},
	{
		name: "approve_network_device",
		description:
			"Approve (NetBird) or authorize (Tailscale) a device that waits for an admin before it can talk to the network.",
		annotations: { destructiveHint: false, idempotentHint: true },
		inputSchema: {
			type: "object",
			properties: {
				id: { type: "string", description: "id from network_devices." },
			},
			required: ["id"],
		},
		run: async (caller, args) =>
			caller.secureNetwork.approveDevice({ id: str(args.id, "id") }),
	},
	{
		name: "create_network_join_key",
		description:
			"Create a join key (NetBird setup key, Tailscale auth key or Headscale pre-auth key). The key is in the answer once and never stored.",
		annotations: { destructiveHint: false, idempotentHint: false },
		inputSchema: {
			type: "object",
			properties: {
				name: { type: "string" },
				reusable: { type: "boolean", default: false },
				expiresInDays: { type: "number", default: 1 },
				assigns: {
					type: "array",
					items: { type: "string" },
					description:
						"NetBird group ids, or Tailscale/Headscale tags like tag:web, that new devices get.",
				},
			},
			required: ["name"],
		},
		run: async (caller, args) =>
			caller.secureNetwork.createKey({
				name: str(args.name, "name"),
				reusable: bool(args.reusable, false),
				expiresInDays:
					typeof args.expiresInDays === "number" ? args.expiresInDays : 1,
				assigns:
					args.assigns === undefined ? [] : strings(args.assigns, "assigns"),
			}),
	},
	{
		name: "revoke_network_join_key",
		description:
			"Revoke a join key so no new device can use it. Devices that already joined stay.",
		annotations: { destructiveHint: true, idempotentHint: true },
		inputSchema: {
			type: "object",
			properties: {
				id: { type: "string", description: "id from the key list." },
			},
			required: ["id"],
		},
		run: async (caller, args) =>
			caller.secureNetwork.revokeKey({ id: str(args.id, "id") }),
	},
	{
		name: "list_notification_events",
		description:
			"List every event a notification channel or rule can send, grouped by area (deploys, backups, servers, security, access, CI, vault). Use the keys in create_notification_rule.",
		annotations: { readOnlyHint: true },
		inputSchema: { type: "object", properties: {} },
		run: async (caller) => caller.notificationRules.catalog(),
	},
	{
		name: "list_notification_rules",
		description:
			"List the extra rules of one notification channel, plus the Dokploy events the channel's own settings send.",
		annotations: { readOnlyHint: true },
		inputSchema: {
			type: "object",
			properties: {
				notificationId: { type: "string", description: "The channel's id." },
			},
			required: ["notificationId"],
		},
		run: async (caller, args) =>
			caller.notificationRules.forChannel({
				notificationId: str(args.notificationId, "notificationId"),
			}),
	},
	{
		name: "create_notification_rule",
		description:
			"Add a rule to a notification channel that is already connected, so the same channel also gets these events for these projects.",
		annotations: { destructiveHint: false, idempotentHint: false },
		inputSchema: {
			type: "object",
			properties: {
				notificationId: { type: "string" },
				name: { type: "string", description: "e.g. Security alerts." },
				events: {
					type: "array",
					items: { type: "string" },
					description: "Event keys from list_notification_events.",
				},
				projectIds: {
					type: "array",
					items: { type: "string" },
					description: "Leave out for every project.",
				},
			},
			required: ["notificationId", "name", "events"],
		},
		run: async (caller, args) =>
			caller.notificationRules.create({
				notificationId: str(args.notificationId, "notificationId"),
				name: str(args.name, "name"),
				events: strings(args.events, "events"),
				projectIds:
					args.projectIds === undefined
						? null
						: strings(args.projectIds, "projectIds"),
			}),
	},
	{
		name: "update_notification_rule",
		description:
			"Change a notification rule's name, events, projects or whether it is on.",
		annotations: { destructiveHint: false, idempotentHint: true },
		inputSchema: {
			type: "object",
			properties: {
				ruleId: { type: "string" },
				name: { type: "string" },
				events: { type: "array", items: { type: "string" } },
				projectIds: {
					type: "array",
					items: { type: "string" },
					description: "An empty list means every project.",
				},
				enabled: { type: "boolean" },
			},
			required: ["ruleId"],
		},
		run: async (caller, args) =>
			caller.notificationRules.update({
				ruleId: str(args.ruleId, "ruleId"),
				name: optionalStr(args.name),
				events:
					args.events === undefined
						? undefined
						: strings(args.events, "events"),
				projectIds:
					args.projectIds === undefined
						? undefined
						: strings(args.projectIds, "projectIds"),
				enabled: typeof args.enabled === "boolean" ? args.enabled : undefined,
			}),
	},
	{
		name: "delete_notification_rule",
		description:
			"Remove a rule from a notification channel. The channel and its other rules stay.",
		annotations: { destructiveHint: true, idempotentHint: true },
		inputSchema: {
			type: "object",
			properties: { ruleId: { type: "string" } },
			required: ["ruleId"],
		},
		run: async (caller, args) =>
			caller.notificationRules.remove({ ruleId: str(args.ruleId, "ruleId") }),
	},
];
