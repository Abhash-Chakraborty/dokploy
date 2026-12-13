import { createHmac } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import path from "node:path";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { paths } from "../../../constants";
import { db } from "../../../db";
import {
	abhashServerMesh,
	applications,
	compose,
	server,
} from "../../../db/schema";
import { betterAuthSecret } from "../../../lib/auth-secret";
import { execAsyncRemote } from "../../../utils/process/execAsync";
import { getDokployUrl } from "../../admin";
import { getAiSettingsByOrganizationId } from "../../ai";
import { getTraefikOverview } from "../../settings";
import { HOST_TARGET } from "../builds/placement";
import { getCiRepo, getCiSettings } from "../ci/settings";
import { activeProvider, activeProviders } from "../mesh/service";
import { sendFactsNotification } from "../notify";
import { meshAddressFor } from "../ssh/address";
import { execPooled } from "../ssh/pool";
import { runAiReview } from "./ai-review";
import {
	providerById,
	pushFiles,
	readRepoFile,
	repoInfo,
	type SecurityProvider,
	workflowPaths,
	workflowRunFile,
} from "./github";
import {
	definesDefaultTlsOption,
	PQ_TLS_FILE,
	pqTlsYaml,
	traefikSupportsHybridPq,
} from "./pq-tls";
import {
	deriveReadiness,
	parseRosenpass,
	type ReadinessLayer,
	rosenpassCommand,
} from "./readiness";
import { scanPatch, scanText } from "./scanner";
import {
	findAudit,
	getSecuritySettings,
	type LeakFinding,
	patchAudit,
	recordLeaks,
	saveAudits,
	type WorkflowAudit,
} from "./store";
import { auditWorkflow, hasCritical, isWorkflowPath } from "./workflow-audit";

const fingerprintKey = createHmac("sha256", betterAuthSecret)
	.update("dokploy:leak-fingerprint:v1")
	.digest("hex");

const describe = (error: unknown) =>
	(error instanceof Error ? error.message : String(error)).slice(0, 300);

export type PushPayload = {
	ref?: string;
	before?: string;
	after?: string;
	deleted?: boolean;
	compare?: string;
	repository?: { full_name?: string; private?: boolean; html_url?: string };
};

/** Project ids of the services deployed from a repository, for scoping alerts. */
export const projectsForRepo = async (
	githubId: string,
	repo: string,
): Promise<string[]> => {
	const [owner = "", name = ""] = repo.split("/");
	const where = <T extends typeof applications | typeof compose>(table: T) =>
		and(
			eq(table.githubId, githubId),
			eq(table.owner, owner),
			eq(table.repository, name),
		);
	const [apps, stacks] = await Promise.all([
		db.query.applications.findMany({
			where: where(applications),
			columns: { applicationId: true },
			with: { environment: { columns: { projectId: true } } },
		}),
		db.query.compose.findMany({
			where: where(compose),
			columns: { composeId: true },
			with: { environment: { columns: { projectId: true } } },
		}),
	]);
	return [...new Set([...apps, ...stacks].map((s) => s.environment.projectId))];
};

const notifyLeaks = async (
	organizationId: string,
	githubId: string,
	repo: string,
	found: LeakFinding[],
) => {
	if (found.length === 0) return;
	const settings = await getSecuritySettings(organizationId);
	const projectIds = await projectsForRepo(githubId, repo).catch(() => []);
	const base = await getDokployUrl().catch(() => "");
	for (const finding of found.slice(0, 5)) {
		await sendFactsNotification(organizationId, {
			title: "Leaked key found",
			event: "leaked-key",
			notificationIds: settings.notificationIds,
			projectIds,
			facts: [
				{ name: "Repository", value: repo },
				{ name: "File", value: `${finding.file}:${finding.line}` },
				{ name: "Kind", value: `${finding.ruleName} (${finding.preview})` },
				{ name: "Commit", value: finding.commit.slice(0, 7) },
				...(finding.url ? [{ name: "On GitHub", value: finding.url }] : []),
				...(base
					? [
							{
								name: "In Dokploy",
								value: `${base}/dashboard/settings/security`,
							},
						]
					: []),
			],
		});
	}
	if (found.length > 5) {
		await sendFactsNotification(organizationId, {
			title: "Leaked key found",
			event: "leaked-key",
			notificationIds: settings.notificationIds,
			projectIds,
			facts: [
				{ name: "Repository", value: repo },
				{ name: "More", value: `${found.length - 5} more in the same push` },
			],
		});
	}
};

const blobUrl = (repo: string, sha: string, file: string, line: number) =>
	`https://github.com/${repo}/blob/${sha}/${file.split("/").map(encodeURIComponent).join("/")}#L${line}`;

/** Leaked keys in what a push added. Exported for CI log storage to reuse the same rules. */
export const scanPushFiles = (
	repo: string,
	sha: string,
	files: Array<{ filename: string; patch?: string }>,
) =>
	files.flatMap((file) =>
		file.patch
			? scanPatch(file.patch, { fingerprintKey }).map((hit) => ({
					repo,
					commit: sha,
					file: file.filename,
					line: hit.line,
					rule: hit.rule,
					ruleName: hit.ruleName,
					severity: hit.severity,
					preview: hit.preview,
					fingerprint: hit.fingerprint,
					url: blobUrl(repo, sha, file.filename, hit.line),
				}))
			: [],
	);

/** Masked hits in any text, keyed the same way as push findings. */
export const scanTextForLeaks = (text: string) =>
	scanText(text, { fingerprintKey });

/**
 * Records keys printed in a CI job's log. Runs on the raw log, before
 * masking, so the same rules that guard pushes see what the job printed.
 */
export const recordCiLogLeaks = async (input: {
	organizationId: string;
	githubId: string;
	repo: string;
	sha: string;
	jobName: string;
	jobUrl: string | null;
	text: string;
}) => {
	const settings = await getSecuritySettings(input.organizationId);
	if (!settings.scanPushes) return [];
	const hits = scanTextForLeaks(input.text).map((hit) => ({
		repo: input.repo,
		commit: input.sha,
		file: `CI log: ${input.jobName}`,
		line: hit.line,
		rule: hit.rule,
		ruleName: hit.ruleName,
		severity: hit.severity,
		preview: hit.preview,
		fingerprint: hit.fingerprint,
		url: input.jobUrl,
	}));
	if (hits.length === 0) return [];
	const added = await recordLeaks(input.organizationId, hits);
	await notifyLeaks(input.organizationId, input.githubId, input.repo, added);
	return added;
};

const auditFiles = async (input: {
	organizationId: string;
	provider: SecurityProvider;
	repo: string;
	sha: string;
	paths: string[];
	isPublic: boolean;
	patches?: Map<string, string>;
}): Promise<WorkflowAudit[]> => {
	const { organizationId, provider, repo, sha } = input;
	const ciRepo = await getCiRepo(organizationId, repo);
	const now = new Date().toISOString();
	const audits: WorkflowAudit[] = [];
	for (const file of input.paths.slice(0, 50)) {
		const text = await readRepoFile(provider, repo, file, sha);
		if (text === null) continue;
		audits.push({
			repo,
			sha,
			path: file,
			auditedAt: now,
			findings: auditWorkflow(text, {
				repoPublic: input.isPublic,
				allowForks: ciRepo.allowForks,
			}),
			ai: null,
		});
	}
	await saveAudits(organizationId, repo, audits);
	const settings = await getSecuritySettings(organizationId);
	if (settings.aiReview && input.patches)
		void reviewWithAi(organizationId, provider, repo, sha, input.patches).catch(
			(error) =>
				console.error(
					`[security] AI review of ${repo} failed: ${describe(error)}`,
				),
		);
	return audits;
};

const reviewWithAi = async (
	organizationId: string,
	provider: SecurityProvider,
	repo: string,
	sha: string,
	patches: Map<string, string>,
) => {
	const settings = await getSecuritySettings(organizationId);
	const all = await getAiSettingsByOrganizationId(organizationId);
	const ai = all.find(
		(a) => a.isEnabled && (!settings.aiId || a.aiId === settings.aiId),
	);
	if (!ai) return;
	for (const [file, patch] of patches) {
		const content = await readRepoFile(provider, repo, file, sha);
		if (content === null) continue;
		const reviewedAt = new Date().toISOString();
		try {
			const findings = await runAiReview(ai, {
				repo,
				path: file,
				content,
				patch,
			});
			await patchAudit(organizationId, repo, sha, file, {
				ai: { findings, model: ai.model, reviewedAt, error: null },
			});
		} catch (error) {
			await patchAudit(organizationId, repo, sha, file, {
				ai: {
					findings: [],
					model: ai.model,
					reviewedAt,
					error: describe(error),
				},
			});
		}
	}
};

/** Handles a push webhook: leaked keys in added lines, then changed workflow files. */
export const handlePushSecurity = async (
	githubId: string,
	payload: PushPayload,
) => {
	const repo = payload.repository?.full_name;
	const after = payload.after;
	if (!repo || !after || payload.deleted || /^0+$/.test(after)) return;
	const provider = await providerById(githubId);
	if (!provider) return;
	const organizationId = provider.gitProvider.organizationId;
	const settings = await getSecuritySettings(organizationId);
	if (!settings.scanPushes && !settings.auditWorkflows) return;

	const files = await pushFiles(provider, repo, payload.before ?? null, after);
	if (settings.scanPushes) {
		const added = await recordLeaks(
			organizationId,
			scanPushFiles(repo, after, files),
		);
		await notifyLeaks(organizationId, githubId, repo, added);
	}
	if (settings.auditWorkflows) {
		const changed = files.filter(
			(f) => isWorkflowPath(f.filename) && f.status !== "removed",
		);
		if (changed.length > 0) {
			const audits = await auditFiles({
				organizationId,
				provider,
				repo,
				sha: after,
				paths: changed.map((f) => f.filename),
				isPublic: payload.repository?.private === false,
				patches: new Map(changed.map((f) => [f.filename, f.patch ?? ""])),
			});
			await notifyCriticalWorkflows(organizationId, repo, audits).catch(
				() => 0,
			);
		}
	}
};

const notifyCriticalWorkflows = async (
	organizationId: string,
	repo: string,
	audits: WorkflowAudit[],
) => {
	const critical = audits.flatMap((audit) =>
		audit.findings
			.filter((finding) => finding.severity === "critical")
			.map((finding) => ({ path: audit.path, finding })),
	);
	if (critical.length === 0) return;
	const base = await getDokployUrl().catch(() => "");
	await sendFactsNotification(organizationId, {
		title: `Critical workflow finding in ${repo}`,
		event: "workflow-critical",
		facts: [
			...critical.slice(0, 5).map(({ path: file, finding }) => ({
				name: `${file}:${finding.line}`,
				value: finding.title,
			})),
			...(critical.length > 5
				? [{ name: "More", value: `${critical.length - 5} more` }]
				: []),
			...(base
				? [{ name: "In Dokploy", value: `${base}/dashboard/settings/security` }]
				: []),
		],
	});
};

/** Audits every workflow file on a repository's default branch now. */
export const auditRepoNow = async (
	organizationId: string,
	githubId: string,
	repo: string,
) => {
	const provider = await providerById(githubId);
	if (!provider || provider.gitProvider.organizationId !== organizationId)
		throw new Error("That GitHub connection isn't in this organization");
	const info = await repoInfo(provider, repo);
	const files = await workflowPaths(provider, repo, info.headSha);
	return auditFiles({
		organizationId,
		provider,
		repo,
		sha: info.headSha,
		paths: files,
		isPublic: info.isPublic,
	});
};

/**
 * Whether a queued job's workflow has a critical finding at the commit it
 * runs. Audits the file then and there when no audit exists yet. Errors
 * count as not blocked, so a GitHub hiccup never stalls CI.
 */
export const workflowBlocked = async (
	organizationId: string,
	githubId: string,
	repo: string,
	runId: number,
): Promise<boolean> => {
	const settings = await getSecuritySettings(organizationId);
	if (!settings.blockRisky) return false;
	try {
		const provider = await providerById(githubId);
		if (!provider) return false;
		const run = await workflowRunFile(provider, repo, runId);
		if (!run) return false;
		const known = await findAudit(organizationId, repo, run.sha, run.path);
		if (known) return hasCritical(known.findings);
		const info = await repoInfo(provider, repo);
		const [audit] = await auditFiles({
			organizationId,
			provider,
			repo,
			sha: run.sha,
			paths: [run.path],
			isPublic: info.isPublic,
		});
		return audit ? hasCritical(audit.findings) : false;
	} catch (error) {
		console.error(
			`[security] workflow check for ${repo} failed: ${describe(error)}`,
		);
		return false;
	}
};

/** CI servers that also run app services. CI jobs get privileged Docker there. */
export const sharedCiServers = async (organizationId: string) => {
	const ci = await getCiSettings(organizationId);
	const out: Array<{ id: string; name: string; services: number }> = [];
	for (const id of ci.servers) {
		const onHost = id === HOST_TARGET;
		const [apps, stacks] = await Promise.all([
			db.$count(
				applications,
				onHost ? isNull(applications.serverId) : eq(applications.serverId, id),
			),
			db.$count(
				compose,
				onHost ? isNull(compose.serverId) : eq(compose.serverId, id),
			),
		]);
		const services = apps + stacks;
		if (services === 0) continue;
		const name = onHost
			? "This server"
			: ((
					await db.query.server.findFirst({
						where: eq(server.serverId, id),
						columns: { name: true },
					})
				)?.name ?? id);
		out.push({ id, name, services });
	}
	return { ciEnabled: ci.enabled, shared: out };
};

export type PqTarget = {
	id: string;
	name: string;
	traefikVersion: string | null;
	supported: boolean;
	on: boolean;
	conflict: boolean;
	error: string | null;
};

const remoteTlsDir = () => paths(true).DYNAMIC_TRAEFIK_PATH;

const CONFLICT_SCRIPT = (dir: string) =>
	`for f in ${dir}/*.yml ${dir}/*.yaml; do [ -f "$f" ] || continue; [ "$(basename "$f")" = "${PQ_TLS_FILE}" ] && continue; if grep -qE 'curvePreferences|minVersion|cipherSuites|sniStrict' "$f"; then echo "---FILE"; cat "$f"; fi; done`;

const hostState = (): { on: boolean; conflict: boolean } => {
	const dir = paths().DYNAMIC_TRAEFIK_PATH;
	const on = existsSync(path.join(dir, PQ_TLS_FILE));
	let conflict = false;
	try {
		for (const name of readdirSync(dir)) {
			if (name === PQ_TLS_FILE || !/\.ya?ml$/.test(name)) continue;
			const text = readFileSync(path.join(dir, name), "utf8");
			if (
				/curvePreferences|minVersion|cipherSuites|sniStrict/.test(text) &&
				definesDefaultTlsOption(text)
			)
				conflict = true;
		}
	} catch {}
	return { on, conflict };
};

/** Hybrid post-quantum HTTPS on Dokploy's Traefik and each server's. */
export const pqTlsStatus = async (
	organizationId: string,
): Promise<PqTarget[]> => {
	const servers = await db.query.server.findMany({
		where: and(
			eq(server.organizationId, organizationId),
			eq(server.serverStatus, "active"),
		),
		columns: { serverId: true, name: true, serverType: true },
	});
	const host = async (): Promise<PqTarget> => {
		const overview = await getTraefikOverview().catch(() => null);
		const version = overview?.currentVersion ?? null;
		return {
			id: HOST_TARGET,
			name: "This server",
			traefikVersion: version,
			supported: traefikSupportsHybridPq(version),
			...hostState(),
			error: overview ? null : "Couldn't read Traefik on this server",
		};
	};
	const remote = async (row: (typeof servers)[number]): Promise<PqTarget> => {
		try {
			const overview = await getTraefikOverview(row.serverId);
			const dir = remoteTlsDir();
			const { stdout } = await execAsyncRemote(
				row.serverId,
				`[ -f ${dir}/${PQ_TLS_FILE} ] && echo PQ_ON; ${CONFLICT_SCRIPT(dir)}`,
			);
			const conflict = stdout
				.split("---FILE")
				.slice(1)
				.some((text) => definesDefaultTlsOption(text));
			return {
				id: row.serverId,
				name: row.name,
				traefikVersion: overview.currentVersion,
				supported: traefikSupportsHybridPq(overview.currentVersion),
				on: stdout.includes("PQ_ON"),
				conflict,
				error:
					overview.versionStatus === "not-found"
						? "No Traefik on this server"
						: null,
			};
		} catch (error) {
			return {
				id: row.serverId,
				name: row.name,
				traefikVersion: null,
				supported: false,
				on: false,
				conflict: false,
				error: describe(error),
			};
		}
	};
	return Promise.all([host(), ...servers.map(remote)]);
};

/** Writes or removes the TLS option file. Traefik's file provider picks it up without a restart. */
export const setPqTls = async (
	organizationId: string,
	target: string,
	on: boolean,
): Promise<PqTarget | null> => {
	const before = (await pqTlsStatus(organizationId)).find(
		(t) => t.id === target,
	);
	if (!before) throw new Error("Server not found");
	if (on && !before.supported)
		throw new Error(
			`Traefik ${before.traefikVersion ?? "(unknown)"} doesn't know X25519MLKEM768. Update Traefik to 3.5 or later first.`,
		);
	if (on && before.conflict)
		throw new Error(
			"Another file in Traefik's dynamic folder already sets the default TLS options. Add the curves there instead.",
		);
	if (target === HOST_TARGET) {
		const dir = paths().DYNAMIC_TRAEFIK_PATH;
		const file = path.join(dir, PQ_TLS_FILE);
		if (on) {
			mkdirSync(dir, { recursive: true });
			writeFileSync(file, pqTlsYaml(), "utf8");
		} else rmSync(file, { force: true });
	} else {
		const dir = remoteTlsDir();
		const encoded = Buffer.from(pqTlsYaml()).toString("base64");
		await execAsyncRemote(
			target,
			on
				? `mkdir -p ${dir} && echo '${encoded}' | base64 -d > ${dir}/${PQ_TLS_FILE}`
				: `rm -f ${dir}/${PQ_TLS_FILE}`,
		);
	}
	return (
		(await pqTlsStatus(organizationId)).find((t) => t.id === target) ?? null
	);
};

/** Reads each mesh server's NetBird client for its Rosenpass state. */
export const rosenpassStatus = async (organizationId: string) => {
	const rows = await db.query.server.findMany({
		where: eq(server.organizationId, organizationId),
		columns: { serverId: true, name: true },
	});
	// Rosenpass is NetBird's. With several networks only the servers on a
	// NetBird one count; with one, every joined server, as before.
	const active = await activeProviders(organizationId);
	const netbirds = active.filter((provider) => provider.kind === "netbird");
	const meshRows =
		active.length > 1
			? netbirds.length === 0
				? []
				: await db.query.abhashServerMesh.findMany({
						where: inArray(
							abhashServerMesh.providerId,
							netbirds.map((provider) => provider.id),
						),
					})
			: await db.query.abhashServerMesh.findMany();
	const joined = new Set(meshRows.map((m) => m.serverId));
	return Promise.all(
		rows
			.filter((r) => joined.has(r.serverId))
			.map(async (row) => {
				try {
					const result = await execPooled(
						row.serverId,
						"netbird status --json 2>/dev/null || netbird status 2>/dev/null",
						{ timeoutMs: 20_000 },
					);
					return {
						serverId: row.serverId,
						name: row.name,
						rosenpass: parseRosenpass(result.stdout),
						error: null,
					};
				} catch (error) {
					return {
						serverId: row.serverId,
						name: row.name,
						rosenpass: null,
						error: describe(error),
					};
				}
			}),
	);
};

/**
 * Reconnects NetBird on each joined server with Rosenpass on or off. Runs
 * detached: the reconnect drops the SSH session when Dokploy reaches the
 * server over the mesh.
 */
export const applyRosenpass = async (organizationId: string, on: boolean) => {
	const servers = await rosenpassStatus(organizationId);
	const script = `nohup sh -c 'sleep 2; netbird down >/dev/null 2>&1; ${rosenpassCommand(on)} >/dev/null 2>&1' >/dev/null 2>&1 &`;
	const results = await Promise.all(
		servers.map(async (s) => {
			try {
				await execPooled(s.serverId, script, { timeoutMs: 20_000 });
				return { name: s.name, ok: true };
			} catch {
				return { name: s.name, ok: false };
			}
		}),
	);
	return {
		applied: results.filter((r) => r.ok).length,
		failed: results.filter((r) => !r.ok).map((r) => r.name),
	};
};

export const quantumReadiness = async (
	organizationId: string,
): Promise<ReadinessLayer[]> => {
	const [tls, mesh, servers] = await Promise.all([
		pqTlsStatus(organizationId).catch(() => [] as PqTarget[]),
		activeProvider(organizationId).catch(() => undefined),
		db.query.server.findMany({
			where: eq(server.organizationId, organizationId),
			columns: { serverId: true, name: true },
		}),
	]);
	const host = tls.find((t) => t.id === HOST_TARGET);
	return deriveReadiness({
		https: {
			on: tls.length > 0 && tls.filter((t) => !t.error).every((t) => t.on),
			traefikVersion: host?.traefikVersion ?? null,
			supported: !!host?.supported,
		},
		mesh: {
			provider: mesh?.kind ?? null,
			rosenpass: !!(mesh?.settings as { rosenpass?: boolean } | undefined)
				?.rosenpass,
		},
		servers: await Promise.all(
			servers.map(async (row) => ({
				name: row.name,
				overMesh: !!(await meshAddressFor(row.serverId).catch(() => null)),
			})),
		),
	});
};
