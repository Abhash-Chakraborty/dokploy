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
import {
	encodeStill,
	previewDir,
	previewsDir,
	previewToolsAvailable,
	takeScreenshots,
} from "./capture";

const KEEP_PER_SERVICE = 20;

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
		.onConflictDoUpdate({ target: abhashPreviewSettings.serviceId, set: values });
	return getPreviewSettings(serviceId);
};

type Domain = { host: string; https: boolean; path: string | null };

const pickDomain = (domains: Domain[]) =>
	[...domains].sort((a, b) => Number(b.https) - Number(a.https))[0];

export const buildPreviewUrl = (domain: Domain, settingsPath: string) => {
	const base = `${domain.https ? "https" : "http"}://${domain.host}`;
	const chosen = settingsPath && settingsPath !== "/" ? settingsPath : domain.path || "/";
	return `${base}${chosen.startsWith("/") ? chosen : `/${chosen}`}`;
};

const loadDeployment = (deploymentId: string) =>
	db.query.deployments.findFirst({
		where: eq(deployments.deploymentId, deploymentId),
		with: {
			// Selecting whole application/compose rows exceeds Postgres's 100-argument limit for json_build_array.
			application: { columns: { applicationId: true }, with: { domains: true } },
			compose: { columns: { composeId: true }, with: { domains: true } },
			previewDeployment: { columns: { previewDeploymentId: true }, with: { domain: true } },
		},
	});

type Scope =
	| { previewDeploymentId: string }
	| { applicationId: string }
	| { composeId: string };

const scopeOf = (
	deployment: NonNullable<Awaited<ReturnType<typeof loadDeployment>>>,
): Scope | null => {
	if (deployment.previewDeploymentId) {
		return { previewDeploymentId: deployment.previewDeploymentId };
	}
	if (deployment.applicationId) return { applicationId: deployment.applicationId };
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

const waitForSite = async (url: string) => {
	const deadline = Date.now() + 60_000;
	while (Date.now() < deadline) {
		try {
			const response = await fetch(url, {
				redirect: "manual",
				signal: AbortSignal.timeout(5000),
			});
			if (response.status < 500) return;
		} catch {}
		await new Promise((resolve) => setTimeout(resolve, 3000));
	}
};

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
	if (Date.now() - lastSweep < 60 * 60 * 1000 || !existsSync(previewsDir())) return;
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

const capture = async (deploymentId: string, force: boolean) => {
	const deployment = await loadDeployment(deploymentId);
	if (!deployment || deployment.status !== "done") return;
	const scope = scopeOf(deployment);
	if (!scope) return;

	const serviceId = deployment.applicationId ?? deployment.composeId;
	const settings = serviceId ? await getPreviewSettings(serviceId) : DEFAULT_SETTINGS;
	if (!settings.enabled && !force) return;

	const domains: Domain[] = deployment.previewDeployment?.domain
		? [deployment.previewDeployment.domain]
		: (deployment.application?.domains ?? deployment.compose?.domains ?? []);
	const domain = pickDomain(domains);

	const base = {
		deploymentId,
		applicationId: deployment.applicationId,
		composeId: deployment.composeId,
		previewDeploymentId: deployment.previewDeploymentId ?? null,
	};
	const save = async (values: Partial<typeof abhashDeploymentPreview.$inferInsert>) => {
		await db
			.insert(abhashDeploymentPreview)
			.values({ ...base, ...values })
			.onConflictDoUpdate({ target: abhashDeploymentPreview.deploymentId, set: values });
	};

	if (!domain) {
		await save({ status: "skipped", error: "The service has no domain" });
		return;
	}
	if (!previewToolsAvailable()) {
		await save({ status: "skipped", error: "Preview tools are not installed" });
		return;
	}

	const url = buildPreviewUrl(domain, settings.path);
	await save({ status: "pending", url, error: null });
	const started = Date.now();
	try {
		await waitForSite(url);
		const shot = await takeScreenshots(url, settings.settleMs);
		if (shot.summary.error || !shot.desktop || !shot.mobile) {
			throw new Error(shot.summary.error ?? "No screenshot was taken");
		}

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
		const previousDir = previous ? previewDir(previous.deploymentId) : undefined;
		const desktop = await encodeStill({
			png: shot.desktop,
			outDir,
			name: "desktop",
			previousThumb: previousDir && path.join(previousDir, "desktop-thumb.webp"),
		});
		const mobile = await encodeStill({
			png: shot.mobile,
			outDir,
			name: "mobile",
			previousThumb: previousDir && path.join(previousDir, "mobile-thumb.webp"),
		});

		await save({
			status: "done",
			error: null,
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
			error: error instanceof Error ? error.message.slice(0, 500) : "Capture failed",
			durationMs: Date.now() - started,
		});
	}
};

// One Chrome at a time: captures queue behind each other instead of competing with builds for memory.
let queue: Promise<void> = Promise.resolve();
const queued = new Set<string>();

export const queuePreviewCapture = (deploymentId: string, options?: { force?: boolean }) => {
	if (queued.has(deploymentId)) return queue;
	queued.add(deploymentId);
	queue = queue
		.then(() => capture(deploymentId, options?.force ?? false))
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

