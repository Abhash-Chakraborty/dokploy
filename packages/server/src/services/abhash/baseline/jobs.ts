import { z } from "zod";
import { summarizeApplyFailures } from "../firewall/apply";
import { defineJob } from "../jobs/registry";
import { applyBaseline } from "./service";

const piece = z.enum(["firewall", "ssh", "fail2ban", "updates", "sysctl"]);

export const baselineApplyJob = defineJob({
	type: "baseline.apply",
	queue: "abhash-infra",
	input: z.object({
		organizationId: z.string(),
		targets: z.array(z.string()).min(1).max(100),
		pieces: z.array(piece).optional(),
	}),
	title: (input) =>
		input.pieces?.length === 1 && input.pieces[0] === "firewall"
			? `Apply the firewall from the security baseline to ${input.targets.length} server(s)`
			: `Apply the security baseline to ${input.targets.length} server(s)`,
	destructive: true,
	timeoutMs: 60 * 60_000,
	run: async ({ input, log, progress }) => {
		const results: Record<string, string> = {};
		let done = 0;
		for (const target of input.targets) {
			try {
				const result = await applyBaseline(target, input.organizationId, {
					pieces: input.pieces,
					log,
				});
				results[target] = result.rolledBack
					? `failed: rolled back, ${result.error}`
					: "applied";
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				results[target] = `failed: ${message}`;
				await log(`ERROR ${message}`);
			}
			done++;
			await progress((done / input.targets.length) * 100);
		}
		const failure = summarizeApplyFailures(results);
		if (failure) throw new Error(failure);
		return results;
	},
});
