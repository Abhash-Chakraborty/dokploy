import { and, desc, eq, like } from "drizzle-orm";
import { z } from "zod";
import { db } from "../../../db";
import {
	abhashSettings,
	applications,
	compose,
	deployments,
	domains,
} from "../../../db/schema";
import { getSetting, setSetting } from "../flags";

/**
 * "Deploy when CI passes": a service built from GitHub follows one
 * workflow on one branch. When a run of it succeeds for a newer commit than
 * the one last deployed, Dokploy sets an optional variable to the commit
 * (an image tag, say) and deploys the service itself, once per run. No API
 * key leaves Dokploy: the poller already reads the repository through the
 * GitHub App.
 */
export const ciDeployRuleSchema = z.object({
	serviceType: z.enum(["application", "compose"]),
	serviceId: z.string().min(1).max(64),
	enabled: z.boolean().default(true),
	/** The workflow file name (release.yml) or its name as GitHub shows it. */
	workflow: z
		.string()
		.trim()
		.min(1)
		.max(200)
		.regex(/^[A-Za-z0-9 _.\-/()]+$/, "Not a workflow name"),
	branch: z
		.string()
		.trim()
		.min(1)
		.max(255)
		.regex(/^[A-Za-z0-9._\-/]+$/, "Not a branch name"),
	/** Set to the commit before deploying; null deploys without touching variables. */
	envVar: z
		.string()
		.regex(/^[A-Za-z_][A-Za-z0-9_]{0,99}$/, "Not a variable name")
		.nullable()
		.default(null),
	shaLength: z.number().int().min(7).max(40).default(12),
	/** The run last deployed, so each run deploys at most once. */
	lastRunId: z.number().int().nullable().default(null),
	lastRunAt: z.string().nullable().default(null),
	lastSha: z.string().nullable().default(null),
	lastDeployedAt: z.string().nullable().default(null),
	lastError: z.string().nullable().default(null),
	checkedAt: z.string().nullable().default(null),
});

export type CiDeployRule = z.infer<typeof ciDeployRuleSchema>;

const rulesKey = (organizationId: string) => `ci.deploy:${organizationId}`;

export const getCiDeployRules = async (
	organizationId: string,
): Promise<CiDeployRule[]> => {
	const stored = await getSetting<unknown[]>(rulesKey(organizationId), []);
	return (Array.isArray(stored) ? stored : []).flatMap((row) => {
		const parsed = ciDeployRuleSchema.safeParse(row);
		return parsed.success ? [parsed.data] : [];
	});
};

export const findCiDeployRule = async (
	organizationId: string,
	serviceType: CiDeployRule["serviceType"],
	serviceId: string,
): Promise<CiDeployRule | null> =>
	(await getCiDeployRules(organizationId)).find(
		(r) => r.serviceType === serviceType && r.serviceId === serviceId,
	) ?? null;

let rulesWrite: Promise<unknown> = Promise.resolve();

/** Read-modify-write of one service's rule; null from `change` removes it. */
export const updateCiDeployRule = (
	organizationId: string,
	serviceType: CiDeployRule["serviceType"],
	serviceId: string,
	change: (current: CiDeployRule | null) => CiDeployRule | null,
	updatedBy?: string,
): Promise<CiDeployRule | null> => {
	const next = rulesWrite.then(async () => {
		const rows = await getCiDeployRules(organizationId);
		const index = rows.findIndex(
			(r) => r.serviceType === serviceType && r.serviceId === serviceId,
		);
		const changed = change(rows[index] ?? null);
		const others = rows.filter((_, i) => i !== index);
		const saved = changed ? ciDeployRuleSchema.parse(changed) : null;
		await setSetting(
			rulesKey(organizationId),
			saved ? [...others, saved] : others,
			updatedBy,
		);
		return saved;
	});
	rulesWrite = next.catch(() => {});
	return next;
};

/** Organizations that have at least one rule. */
export const organizationsWithCiDeploy = async (): Promise<string[]> => {
	const rows = await db
		.select({ key: abhashSettings.key })
		.from(abhashSettings)
		.where(like(abhashSettings.key, "ci.deploy:%"));
	return rows.map((r) => r.key.slice("ci.deploy:".length));
};

/** The parts of a workflow run this feature reads. */
export type DeployRun = {
	id: number;
	name?: string | null;
	path?: string | null;
	head_branch?: string | null;
	head_sha?: string | null;
	status?: string | null;
	conclusion?: string | null;
	created_at?: string | null;
	run_attempt?: number;
	html_url?: string | null;
};

/** Whether a rule's workflow is this run's: by file name, path or display name. */
export const runMatchesWorkflow = (run: DeployRun, workflow: string) => {
	const want = workflow.trim().toLowerCase();
	const path = (run.path ?? "").toLowerCase().split("@")[0] ?? "";
	const file = path.split("/").pop() ?? "";
	return (
		file === want ||
		path === want ||
		path === `.github/workflows/${want}` ||
		(run.name ?? "").toLowerCase() === want
	);
};

/**
 * The run to deploy now, if any: the newest successful run of the rule's
 * workflow on its branch that is newer than the one last deployed. Runs
 * come from "list workflow runs", newest first.
 */
export const pickRunToDeploy = (
	rule: Pick<CiDeployRule, "workflow" | "branch" | "lastRunId" | "lastRunAt">,
	runs: DeployRun[],
): DeployRun | null => {
	const newest = runs
		.filter(
			(r) =>
				r.status === "completed" &&
				r.conclusion === "success" &&
				r.head_branch === rule.branch &&
				!!r.head_sha &&
				runMatchesWorkflow(r, rule.workflow),
		)
		.sort(
			(a, b) =>
				Date.parse(b.created_at ?? "") - Date.parse(a.created_at ?? "") ||
				b.id - a.id,
		)[0];
	if (!newest) return null;
	if (newest.id === rule.lastRunId) return null;
	if (
		rule.lastRunAt &&
		Date.parse(newest.created_at ?? "") <= Date.parse(rule.lastRunAt)
	)
		return null;
	return newest;
};

/**
 * Sets one variable in a .env text and leaves every other line, comment
 * and secret reference exactly as it was.
 */
export const setEnvValue = (
	env: string | null | undefined,
	key: string,
	value: string,
): string => {
	const lines = (env ?? "").split("\n");
	const line = `${key}=${value}`;
	const pattern = new RegExp(`^\\s*(export\\s+)?${key}\\s*=`);
	let found = false;
	const next = lines.map((l) => {
		if (!pattern.test(l)) return l;
		found = true;
		return line;
	});
	if (found) return next.join("\n");
	const text = next.join("\n");
	if (text.trim() === "") return line;
	return `${text.replace(/\n*$/, "")}\n${line}`;
};

export const deployTitle = (workflow: string, sha: string) =>
	`CI ${workflow} ${sha.slice(0, 12)}`;

export type CiDeployService = {
	serviceType: CiDeployRule["serviceType"];
	serviceId: string;
	name: string;
	organizationId: string;
	sourceType: string;
	githubId: string | null;
	owner: string | null;
	repository: string | null;
	branch: string | null;
	serverId: string | null;
	env: string | null;
};

export const findCiDeployService = async (
	serviceType: CiDeployRule["serviceType"],
	serviceId: string,
): Promise<CiDeployService | null> => {
	if (serviceType === "compose") {
		const row = await db.query.compose.findFirst({
			where: eq(compose.composeId, serviceId),
			with: { environment: { with: { project: true } } },
		});
		if (!row) return null;
		return {
			serviceType,
			serviceId,
			name: row.name,
			organizationId: row.environment.project.organizationId,
			sourceType: row.sourceType,
			githubId: row.githubId,
			owner: row.owner,
			repository: row.repository,
			branch: row.branch,
			serverId: row.serverId,
			env: row.env,
		};
	}
	const row = await db.query.applications.findFirst({
		where: eq(applications.applicationId, serviceId),
		with: { environment: { with: { project: true } } },
	});
	if (!row) return null;
	return {
		serviceType,
		serviceId,
		name: row.name,
		organizationId: row.environment.project.organizationId,
		sourceType: row.sourceType,
		githubId: row.githubId,
		owner: row.owner,
		repository: row.repository,
		branch: row.branch,
		serverId: row.serverId,
		env: row.env,
	};
};

/** Writes the service's variables; the column encrypts them on the way in. */
export const writeServiceEnv = async (
	service: Pick<CiDeployService, "serviceType" | "serviceId">,
	env: string,
) => {
	if (service.serviceType === "compose")
		await db
			.update(compose)
			.set({ env })
			.where(eq(compose.composeId, service.serviceId));
	else
		await db
			.update(applications)
			.set({ env })
			.where(eq(applications.applicationId, service.serviceId));
};

/** https://host of the service's first domain, for the GitHub deployment. */
export const serviceUrl = async (
	service: Pick<CiDeployService, "serviceType" | "serviceId">,
): Promise<string | null> => {
	const row = await db.query.domains.findFirst({
		where:
			service.serviceType === "compose"
				? eq(domains.composeId, service.serviceId)
				: eq(domains.applicationId, service.serviceId),
		orderBy: domains.createdAt,
	});
	if (!row) return null;
	const path = row.path && row.path !== "/" ? row.path : "";
	return `${row.https ? "https" : "http"}://${row.host}${path}`;
};

/** The newest deployment of a service with this title, to follow its outcome. */
export const latestDeploymentTitled = (
	service: Pick<CiDeployService, "serviceType" | "serviceId">,
	title: string,
) =>
	db.query.deployments.findFirst({
		where: and(
			service.serviceType === "compose"
				? eq(deployments.composeId, service.serviceId)
				: eq(deployments.applicationId, service.serviceId),
			eq(deployments.title, title),
		),
		orderBy: desc(deployments.createdAt),
		columns: { deploymentId: true, status: true, createdAt: true },
	});

/** The deploy job handed to the app's deployment queue. */
export type CiDeployJob = {
	serviceType: CiDeployRule["serviceType"];
	serviceId: string;
	serverId: string | null;
	title: string;
	description: string;
	source: string;
};

type Enqueue = (job: CiDeployJob) => Promise<{ status: string }>;

const shared = globalThis as unknown as { __abhashCiDeployEnqueue?: Enqueue };

/**
 * The app registers its deployment queue here, so a CI deploy goes through
 * the same queue, freeze windows and approvals as any other deploy.
 */
export const registerCiDeployQueue = (enqueue: Enqueue) => {
	shared.__abhashCiDeployEnqueue = enqueue;
};

export const enqueueCiDeploy = (job: CiDeployJob) => {
	const enqueue = shared.__abhashCiDeployEnqueue;
	if (!enqueue) throw new Error("The deployment queue isn't running");
	return enqueue(job);
};

/**
 * The title and description a git deploy ends with. A deploy normally
 * takes the commit message as its title; a CI deploy keeps its own title,
 * so the deployments list shows which run deployed it.
 */
export const deployedCommitLabel = (
	titleLog: string,
	commit: { message: string; hash: string },
	descriptionLog = "",
): { title: string; description: string } =>
	titleLog.startsWith("CI ")
		? {
				title: titleLog,
				description: `Commit: ${commit.hash} ${commit.message}`.trim(),
			}
		: {
				title: commit.message,
				// A deploy started by a tag keeps saying which one.
				description: descriptionLog.startsWith("Tag: ")
					? `${descriptionLog}\nCommit: ${commit.hash}`
					: `Commit: ${commit.hash}`,
			};
