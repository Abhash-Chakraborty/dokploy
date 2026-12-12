import { eq } from "drizzle-orm";
import { db } from "../../../db";
import { type AbhashJobActor, abhashJob } from "../../../db/schema";
import { createJobLogger } from "./logs";
import { getJobDefinition, type JobRow } from "./registry";

const DEFAULT_TIMEOUT_MS = 60 * 60_000;

// One set per process; Next.js bundles routes separately.
const shared = globalThis as unknown as { __abhashInlineJobs?: Set<string> };
shared.__abhashInlineJobs ??= new Set();
const inProcess = shared.__abhashInlineJobs;

const errorMessage = (error: unknown) =>
	error instanceof Error ? error.message : String(error);

/** True while a job started by `runJobInProcess` is still running here. */
export const isRunningInProcess = (jobId: string) => inProcess.has(jobId);

/**
 * Runs a registered job in this process when the job engine is off, with
 * the same row, log and result the worker would write, so its UI works the
 * same either way. The call returns once the row exists; the work goes on
 * in the background. It doesn't survive a restart of Dokploy.
 */
export const runJobInProcess = async (
	type: string,
	rawInput: unknown,
	options: { actor: AbhashJobActor; organizationId: string | null },
): Promise<JobRow> => {
	const definition = getJobDefinition(type);
	if (!definition) throw new Error(`Unknown job type: ${type}`);
	const input = definition.input.parse(rawInput);
	const target = definition.target?.(input) ?? null;
	const startedAt = new Date();
	const [row] = await db
		.insert(abhashJob)
		.values({
			type,
			title: definition.title(input),
			organizationId: options.organizationId,
			actor: options.actor,
			input: input as Record<string, unknown>,
			targetType: target?.type,
			targetId: target?.id,
			status: "running",
			startedAt,
			attempts: 1,
		})
		.returning();
	if (!row) throw new Error("Could not record the job");

	inProcess.add(row.id);
	const secrets = new Set<string>();
	const log = createJobLogger(row.id, secrets);
	const controller = new AbortController();
	const timeout = setTimeout(
		() => controller.abort(new Error("Timed out")),
		definition.timeoutMs ?? DEFAULT_TIMEOUT_MS,
	);
	const finish = (values: Partial<JobRow>) =>
		db
			.update(abhashJob)
			.set({ ...values, finishedAt: new Date() })
			.where(eq(abhashJob.id, row.id));

	void definition
		.run({
			job: row,
			input,
			signal: controller.signal,
			log,
			progress: async (percent) => {
				await db
					.update(abhashJob)
					.set({ progress: Math.max(0, Math.min(100, Math.round(percent))) })
					.where(eq(abhashJob.id, row.id));
			},
			redact: (value) => {
				if (value) secrets.add(value);
			},
		})
		.then((result) =>
			finish({ status: "succeeded", result: result ?? null, progress: 100 }),
		)
		.catch(async (error) => {
			await log(`ERROR: ${errorMessage(error)}`).catch(() => {});
			await finish({ status: "failed", error: errorMessage(error) });
		})
		.catch(() => {})
		.finally(() => {
			clearTimeout(timeout);
			inProcess.delete(row.id);
		});
	return row;
};
