import { existsSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import path from "node:path";
import { and, desc, eq, inArray, isNotNull, isNull, ne, or } from "drizzle-orm";
import { db } from "../../../db";
import {
	abhashDeploymentPreview,
	abhashPreviewSettings,
	deployments,
} from "../../../db/schema";
import { publishedDomains } from "../mesh/published";
import {
	encodeStill,
	previewDir,
	previewsDir,
	previewToolsAvailable,
	takePreview,
} from "./capture";
import {
	describeUnreachable,
	discoverTargets,
	type TargetDomain,
	type TargetService,
} from "./targets";

const KEEP_PER_SERVICE = 20;

export const BLANK_PAGE =
	'The page stayed blank. It may only draw after sign-in, or need a longer "Wait after load" in preview settings';
/** Kept on a finished preview whose page asks to sign in, since previews can't sign in. */
export const SIGN_IN_PAGE = "Shows a sign-in page";

export type PreviewSettings = {
	enabled: boolean;
	path: string;
	settleMs: number;
};

const DEFAULT_SETTINGS: PreviewSettings = {
	enabled: true,
	path: "/",
	settleMs: 1500,
};

export const getPreviewSettings = async (
	serviceId: string,
): Promise<PreviewSettings> => {
	const row = await db.query.abhashPreviewSettings.findFirst({
		where: eq(abhashPreviewSettings.serviceId, serviceId),
	});
	return row
		? { enabled: row.enabled, path: row.path, settleMs: row.settleMs }
		: DEFAULT_SETTINGS;
};

export const setPreviewSettings = async (
	serviceId: string,
	settings: PreviewSettings,
) => {
	const values = { ...settings, updatedAt: new Date() };
	await db
		.insert(abhashPreviewSettings)
		.values({ serviceId, ...values })
		.onConflictDoUpdate({
			target: abhashPreviewSettings.serviceId,
			set: values,
		});
	return getPreviewSettings(serviceId);
};

const organizationOf = {
	columns: {},
	with: { project: { columns: { organizationId: true } } },
} as const;

const loadDeployment = (deploymentId: string) =>
	db.query.deployments.findFirst({
		where: eq(deployments.deploymentId, deploymentId),
		with: {
			// Selecting whole application/compose rows exceeds Postgres's 100-argument limit for json_build_array.
			application: {
				columns: { applicationId: true, appName: true, serverId: true },
				with: { domains: true, ports: true, environment: organizationOf },
			},
			compose: {
				columns: {
					composeId: true,
					appName: true,
					serverId: true,
					composeType: true,
				},
				with: { domains: true, environment: organizationOf },
			},
			previewDeployment: {
				columns: {
					previewDeploymentId: true,
					appName: true,
					applicationId: true,
				},
				with: {
					domain: true,
					application: {
						columns: { serverId: true },
						with: { ports: true, environment: organizationOf },
					},
				},
			},
		},
	});

type LoadedDeployment = NonNullable<Awaited<ReturnType<typeof loadDeployment>>>;

const serviceOf = (
	deployment: LoadedDeployment,
): { service: TargetService; remote: boolean } | null => {
	const domainHints = (domains: TargetDomain[]) =>
		domains.flatMap((domain) =>
			domain.port
				? [{ port: domain.port, serviceName: domain.serviceName }]
				: [],
		);
	const portHints = (ports: { targetPort: number; protocol: string }[]) =>
		ports
			.filter((port) => port.protocol === "tcp")
			.map((port) => ({ port: port.targetPort }));

	const preview = deployment.previewDeployment;
	if (preview) {
		const domains = preview.domain ? [preview.domain] : [];
		return {
			service: {
				kind: "application",
				appName: preview.appName,
				domains,
				hints: [
					...domainHints(domains),
					...portHints(preview.application?.ports ?? []),
				],
			},
			remote: Boolean(preview.application?.serverId),
		};
	}
	const { application, compose } = deployment;
	if (application) {
		return {
			service: {
				kind: "application",
				appName: application.appName,
				domains: application.domains,
				hints: [
					...domainHints(application.domains),
					...portHints(application.ports),
				],
			},
			remote: Boolean(application.serverId),
		};
	}
	if (compose) {
		return {
			service: {
				kind: compose.composeType === "stack" ? "stack" : "compose",
				appName: compose.appName,
				domains: compose.domains,
				hints: domainHints(compose.domains),
			},
			remote: Boolean(compose.serverId),
		};
	}
	return null;
};

type Scope =
	| { previewDeploymentId: string }
	| { applicationId: string }
	| { composeId: string };

const scopeOf = (deployment: LoadedDeployment): Scope | null => {
	if (deployment.previewDeploymentId) {
		return { previewDeploymentId: deployment.previewDeploymentId };
	}
	if (deployment.applicationId)
		return { applicationId: deployment.applicationId };
	if (deployment.composeId) return { composeId: deployment.composeId };
	return null;
};

const scopeWhere = (scope: Scope) =>
	"previewDeploymentId" in scope
		? eq(abhashDeploymentPreview.previewDeploymentId, scope.previewDeploymentId)
		: "applicationId" in scope
			? and(
					eq(abhashDeploymentPreview.applicationId, scope.applicationId),
					isNull(abhashDeploymentPreview.previewDeploymentId),
				)
			: eq(abhashDeploymentPreview.composeId, scope.composeId);

const prune = async (scope: Scope) => {
	const old = await db
		.select({
			id: abhashDeploymentPreview.id,
			deploymentId: abhashDeploymentPreview.deploymentId,
		})
		.from(abhashDeploymentPreview)
		.where(scopeWhere(scope))
		.orderBy(desc(abhashDeploymentPreview.createdAt))
		.offset(KEEP_PER_SERVICE);
	if (old.length === 0) return;
	await db.delete(abhashDeploymentPreview).where(
		inArray(
			abhashDeploymentPreview.id,
			old.map((row) => row.id),
		),
	);
	for (const row of old) {
		await rm(previewDir(row.deploymentId), { recursive: true, force: true });
	}
};

let lastSweep = 0;
/** Deleted deployments take their rows with them; this removes their files. */
const sweepOrphans = async () => {
	if (Date.now() - lastSweep < 60 * 60 * 1000 || !existsSync(previewsDir()))
		return;
	lastSweep = Date.now();
	const dirs = await readdir(previewsDir());
	if (dirs.length === 0) return;
	const known = new Set(
		(
			await db
				.select({ deploymentId: abhashDeploymentPreview.deploymentId })
				.from(abhashDeploymentPreview)
				.where(inArray(abhashDeploymentPreview.deploymentId, dirs))
		).map((row) => row.deploymentId),
	);
	for (const dir of dirs) {
		if (!known.has(dir)) {
			await rm(path.join(previewsDir(), dir), { recursive: true, force: true });
		}
	}
};

const capture = async (deploymentId: string) => {
	const deployment = await loadDeployment(deploymentId);
	if (deployment?.status !== "done") return;
	const scope = scopeOf(deployment);
	const found = serviceOf(deployment);
	if (!scope || !found) return;

	const base = {
		deploymentId,
		applicationId: deployment.applicationId,
		composeId: deployment.composeId,
		previewDeploymentId: deployment.previewDeploymentId ?? null,
	};
	const save = async (
		values: Partial<typeof abhashDeploymentPreview.$inferInsert>,
	) => {
		await db
			.insert(abhashDeploymentPreview)
			.values({ ...base, ...values })
			.onConflictDoUpdate({
				target: abhashDeploymentPreview.deploymentId,
				set: values,
			});
	};
	const skip = (reason: string) => save({ status: "skipped", error: reason });

	const serviceId =
		deployment.applicationId ??
		deployment.composeId ??
		deployment.previewDeployment?.applicationId;
	const settings = serviceId
		? await getPreviewSettings(serviceId)
		: DEFAULT_SETTINGS;
	if (!settings.enabled) return skip("Previews are off for this service");
	if (!previewToolsAvailable()) return skip("Preview tools are not installed");

	const organizationId = (
		deployment.application ??
		deployment.compose ??
		deployment.previewDeployment?.application
	)?.environment?.project?.organizationId;
	// A service NetBird's reverse proxy publishes is previewed at that domain too.
	const published =
		organizationId && !found.remote
			? await publishedDomains(organizationId, found.service)
			: [];
	const { targets, containers } = await discoverTargets(
		{
			...found.service,
			domains: [
				...found.service.domains,
				...published.map((entry) => ({
					host: entry.domain,
					https: true,
					path: null,
					forwardAuthEnabled: entry.gated || entry.private,
				})),
			],
		},
		{ path: settings.path, remote: found.remote },
	);
	if (targets.length === 0) {
		if (found.remote)
			return skip("Previews of services on remote servers need a domain");
		if (containers === 0) return skip("Nothing is running for this service");
		return skip("No container of this service listens on a port");
	}

	await save({
		status: "pending",
		url: targets[0]?.label ?? null,
		source: targets[0]?.source ?? null,
		error: null,
	});
	const started = Date.now();
	try {
		const shot = await takePreview(targets, settings.settleMs);
		if (shot.summary.unreachable) {
			await save({
				status: "skipped",
				error: describeUnreachable(targets),
				durationMs: Date.now() - started,
			});
			return;
		}
		if (shot.summary.error || !shot.desktop || !shot.mobile) {
			throw new Error(shot.summary.error ?? "No preview was taken");
		}
		if (shot.summary.blank) {
			await save({
				status: "skipped",
				url:
					targets.find((target) => target.url === shot.summary.url)?.label ??
					null,
				error: BLANK_PAGE,
				durationMs: Date.now() - started,
			});
			return;
		}
		const chosen =
			targets.find((target) => target.url === shot.summary.url) ?? targets[0];

		const previous = await db.query.abhashDeploymentPreview.findFirst({
			where: and(
				scopeWhere(scope),
				eq(abhashDeploymentPreview.status, "done"),
				ne(abhashDeploymentPreview.deploymentId, deploymentId),
				isNotNull(abhashDeploymentPreview.capturedAt),
			),
			orderBy: desc(abhashDeploymentPreview.capturedAt),
		});
		const outDir = previewDir(deploymentId);
		const previousDir = previous
			? previewDir(previous.deploymentId)
			: undefined;
		const desktop = await encodeStill({
			png: shot.desktop,
			outDir,
			name: "desktop",
			previousThumb:
				previousDir && path.join(previousDir, "desktop-thumb.webp"),
		});
		const mobile = await encodeStill({
			png: shot.mobile,
			outDir,
			name: "mobile",
			previousThumb: previousDir && path.join(previousDir, "mobile-thumb.webp"),
		});

		await save({
			status: "done",
			error: shot.summary.signIn ? SIGN_IN_PAGE : null,
			url: chosen?.label ?? null,
			source: chosen?.source ?? null,
			title: shot.summary.title || null,
			httpStatus: shot.summary.status ?? null,
			desktopBytes: desktop.bytes,
			mobileBytes: mobile.bytes,
			desktopDiff: desktop.diff,
			mobileDiff: mobile.diff,
			durationMs: Date.now() - started,
			capturedAt: new Date(),
		});
		await prune(scope);
		await sweepOrphans();
	} catch (error) {
		await save({
			status: "failed",
			error:
				error instanceof Error ? error.message.slice(0, 500) : "Preview failed",
			durationMs: Date.now() - started,
		});
	}
};

// One Chrome at a time: captures queue behind each other instead of competing with builds for memory.
let queue: Promise<void> = Promise.resolve();
const queued = new Set<string>();

export const queuePreviewCapture = (deploymentId: string) => {
	if (queued.has(deploymentId)) return queue;
	queued.add(deploymentId);
	queue = queue
		.then(() => capture(deploymentId))
		.catch((error) => console.error("Preview capture failed", error))
		.finally(() => queued.delete(deploymentId));
	return queue;
};

export const findPreviewByDeployment = (deploymentId: string) =>
	db.query.abhashDeploymentPreview.findFirst({
		where: eq(abhashDeploymentPreview.deploymentId, deploymentId),
	});

export const listPreviews = (
	serviceId: { applicationId: string } | { composeId: string },
	limit = KEEP_PER_SERVICE,
) =>
	db.query.abhashDeploymentPreview.findMany({
		where:
			"applicationId" in serviceId
				? eq(abhashDeploymentPreview.applicationId, serviceId.applicationId)
				: eq(abhashDeploymentPreview.composeId, serviceId.composeId),
		orderBy: desc(abhashDeploymentPreview.createdAt),
		limit,
	});

/** The newest finished capture of each service, for cards and lists. */
export const latestPreviews = async (serviceIds: string[]) => {
	if (serviceIds.length === 0) return [];
	const rows = await db
		.select()
		.from(abhashDeploymentPreview)
		.where(
			and(
				eq(abhashDeploymentPreview.status, "done"),
				isNull(abhashDeploymentPreview.previewDeploymentId),
				or(
					inArray(abhashDeploymentPreview.applicationId, serviceIds),
					inArray(abhashDeploymentPreview.composeId, serviceIds),
				),
			),
		)
		.orderBy(desc(abhashDeploymentPreview.capturedAt));
	const seen = new Map<string, (typeof rows)[number]>();
	for (const row of rows) {
		const key = row.applicationId ?? row.composeId;
		if (key && !seen.has(key)) seen.set(key, row);
	}
	return [...seen.values()];
};

export const previewsForDeployments = (deploymentIds: string[]) =>
	deploymentIds.length === 0
		? Promise.resolve([])
		: db.query.abhashDeploymentPreview.findMany({
				where: inArray(abhashDeploymentPreview.deploymentId, deploymentIds),
			});
