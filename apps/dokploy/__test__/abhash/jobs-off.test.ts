import { db } from "@dokploy/server/db";
import { enqueueJobForActor } from "@dokploy/server/services/abhash/agents/approvals";
import {
	defineJob,
	enqueueJob,
	JobsOffError,
} from "@dokploy/server/services/abhash/jobs";
import { describe, expect, it } from "vitest";
import { z } from "zod";

defineJob({
	type: "test.jobs-off",
	queue: "abhash-infra",
	input: z.object({}),
	title: () => "jobs off",
	run: async () => null,
});

describe("with background jobs off", () => {
	it("refuses to queue a job instead of leaving it queued forever", async () => {
		const insert = db.insert as unknown as { mock: { calls: unknown[] } };
		const before = insert.mock.calls.length;
		await expect(
			enqueueJob(
				"test.jobs-off",
				{},
				{
					actor: { type: "system" },
					organizationId: null,
				},
			),
		).rejects.toBeInstanceOf(JobsOffError);
		expect(insert.mock.calls.length).toBe(before);
	});

	it("says where to turn them on, for the toast", async () => {
		await expect(
			enqueueJobForActor(
				"test.jobs-off",
				{},
				{
					actor: { type: "user", id: "u1", name: "u@example.com" } as never,
					organizationId: "org-1",
				},
			),
		).rejects.toThrow(/Background jobs are off.*Activity in the sidebar/);
	});
});
