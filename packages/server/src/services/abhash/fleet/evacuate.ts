import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../../../db";
import { type AbhashJobActor, abhashJob } from "../../../db/schema";
import { transferService } from "../../transfer";
import { enqueueJobForActor } from "../agents/approvals";
import { isFlagEnabled } from "../flags";
import { createJobLogger } from "../jobs/logs";
import { JobsOffError } from "../jobs/queue";
import { defineJob, type JobRow } from "../jobs/registry";

export const EVACUATE_JOB = "servers.evacuate";

const SERVICE_TYPES = [
	"application",
	"compose",
	"postgres",
	"mysql",
	"mariadb",
	"mongo",
	"redis",
	"libsql",
] as const;

export type EvacuationStatus = "waiting" | "moving" | "done" | "failed";

export type EvacuationItem = {
	serviceType: (typeof SERVICE_TYPES)[number];
	serviceId: string;
	name: string;
	projectName: string;
	status: EvacuationStatus;
	message?: string;
};

export const evacuateInput = z.object({
	organizationId: z.string(),
	sourceServerId: z.string().min(1),
	sourceName: z.string(),
	targetServerId: z.string().min(1).nullable(),
	removeSourceData: z.boolean().default(false),
	services: z
		.array(
			z.object({
				serviceType: z.enum(SERVICE_TYPES),
				serviceId: z.string().min(1),
				name: z.string(),
				projectName: z.string(),
			}),
		)
		.min(1)
		.max(500),
});

export type EvacuateInput = z.infer<typeof evacuateInput>;

const errorMessage = (error: unknown) =>
	error instanceof Error ? error.message : String(error);

/**
 * Moves one service at a time, so two copies never compete for the same
 * disk or network, and keeps going after a failure: one stuck service
 * shouldn't keep the rest on a server that is being emptied.
 */
export const runEvacuation = async (
	services: EvacuateInput["services"],
	options: {
		move: (
			service: EvacuateInput["services"][number],
			log: (line: string) => void,
		) => Promise<unknown>;
		onChange?: (items: EvacuationItem[]) => Promise<void> | void;
		log?: (line: string) => void;
		signal?: AbortSignal;
	},
) => {
	const items: EvacuationItem[] = services.map((service) => ({
		...service,
		status: "waiting",
	}));
	const log = options.log ?? (() => {});
	await options.onChange?.(items);
	for (const item of items) {
		if (options.signal?.aborted) break;
		item.status = "moving";
		await options.onChange?.(items);
		let lastLine = "";
		try {
			await options.move(item, (line) => {
				if (line.trim()) lastLine = line.trim();
				log(`[${item.name}] ${line}`);
			});
			item.status = "done";
		} catch (error) {
			item.status = "failed";
			item.message = errorMessage(error) || lastLine;
			log(`[${item.name}] Failed: ${item.message}`);
		}
		await options.onChange?.(items);
	}
	return {
		items,
		moved: items.filter((item) => item.status === "done").length,
		failed: items.filter((item) => item.status === "failed").length,
	};
};

const saveItems = async (jobId: string, items: EvacuationItem[]) => {
	const finished = items.filter(
		(item) => item.status === "done" || item.status === "failed",
	).length;
	await db
		.update(abhashJob)
		.set({
			result: { items },
			progress: Math.round((finished / Math.max(items.length, 1)) * 100),
		})
		.where(eq(abhashJob.id, jobId));
};

const run = async ({
	job,
	input,
	log,
	signal,
}: {
	job: JobRow;
	input: EvacuateInput;
	log: (line: string) => Promise<void>;
	signal: AbortSignal;
}) => {
	const summary = await runEvacuation(input.services, {
		signal,
		log: (line) => void log(line),
		onChange: (items) => saveItems(job.id, items),
		move: (service, onLine) =>
			transferService(
				{
					serviceType: service.serviceType,
					serviceId: service.serviceId,
					targetServerId: input.targetServerId,
					removeSourceData: input.removeSourceData,
					organizationId: input.organizationId,
				},
				onLine,
			),
	});
	if (summary.failed > 0) {
		throw new Error(
			`${summary.failed} of ${summary.items.length} service${summary.items.length === 1 ? "" : "s"} could not be moved`,
		);
	}
	return summary;
};

export const evacuateJob = defineJob({
	type: EVACUATE_JOB,
	queue: "abhash-infra",
	input: evacuateInput,
	title: (input) =>
		`Move ${input.services.length} service${input.services.length === 1 ? "" : "s"} off ${input.sourceName}`,
	target: (input) => ({ type: "server", id: input.sourceServerId }),
	lock: (input) => ({ key: `evacuate:${input.sourceServerId}`, limit: 1 }),
	destructive: true,
	timeoutMs: 12 * 60 * 60_000,
	run,
});

/**
 * Without the job engine a person can still empty a server: the run happens
 * in this process and records the same job row and log, so the dialog can
 * be closed and reopened. It doesn't survive a restart of Dokploy.
 */
const runInline = async (
	input: EvacuateInput,
	actor: AbhashJobActor,
): Promise<JobRow> => {
	const startedAt = new Date();
	const [row] = await db
		.insert(abhashJob)
		.values({
			type: EVACUATE_JOB,
			title: evacuateJob.title(input),
			organizationId: input.organizationId,
			actor,
			input: input as Record<string, unknown>,
			targetType: "server",
			targetId: input.sourceServerId,
			status: "running",
			startedAt,
			attempts: 1,
		})
		.returning();
	if (!row) throw new Error("Could not record the job");
	const log = createJobLogger(row.id, new Set());
	const finish = (values: Partial<JobRow>) =>
		db
			.update(abhashJob)
			.set({ ...values, finishedAt: new Date() })
			.where(eq(abhashJob.id, row.id));
	void run({
		job: row,
		input,
		log,
		signal: new AbortController().signal,
	})
		.then((result) => finish({ status: "succeeded", result, progress: 100 }))
		.catch(async (error) => {
			await log(`ERROR: ${errorMessage(error)}`).catch(() => {});
			await finish({ status: "failed", error: errorMessage(error) });
		})
		.catch(() => {});
	return row;
};

export const findActiveEvacuation = async (
	organizationId: string,
	sourceServerId: string,
) => {
	const latest = await latestEvacuation(organizationId, sourceServerId);
	return latest && (latest.status === "queued" || latest.status === "running")
		? latest
		: null;
};

export const latestEvacuation = async (
	organizationId: string,
	sourceServerId: string,
) =>
	(await db.query.abhashJob.findFirst({
		where: and(
			eq(abhashJob.organizationId, organizationId),
			eq(abhashJob.type, EVACUATE_JOB),
			eq(abhashJob.targetType, "server"),
			eq(abhashJob.targetId, sourceServerId),
		),
		orderBy: desc(abhashJob.createdAt),
	})) ?? null;

export const startEvacuation = async (
	input: EvacuateInput,
	actor: AbhashJobActor,
) => {
	if (await isFlagEnabled("jobs.enabled")) {
		return enqueueJobForActor(EVACUATE_JOB, input, {
			actor,
			organizationId: input.organizationId,
		});
	}
	// An agent's move may need a person's approval, which needs the engine.
	if (actor.type !== "user") throw new JobsOffError();
	return { approval: null, job: await runInline(input, actor) };
};
