import { z } from "zod";
import { defineJob } from "../jobs/registry";
import { runMonthlyBackupCheck } from "./check";

/** Needs no key: it only looks at the newest object of each backup. */
export const monthlyBackupCheckJob = defineJob({
	type: "backup.monthly-check",
	queue: "abhash-backup",
	input: z.object({}),
	title: () => "Monthly backup check",
	timeoutMs: 2 * 60 * 60_000,
	lock: () => ({ key: "backup:monthly-check", limit: 1 }),
	run: async ({ log }) => runMonthlyBackupCheck(log),
});
