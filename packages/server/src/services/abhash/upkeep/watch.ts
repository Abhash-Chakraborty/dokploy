import { scheduleJob } from "node-schedule";
import { IS_CLOUD } from "../../../constants";
import { runExternalExpiry } from "../access-rules/externals";
import { expireDevopsAccess } from "../devops";
import { pruneInbox } from "../inbox";
import { getPlatformDefaults } from "../platform-defaults";
import { notifyDrillFailure, runRecoveryDrill } from "./recovery";
import { sendUpkeepDigest } from "./report";
import { sampleAll, upkeepTargets } from "./samples";

let started = false;

const organizations = async () => [
	...new Set((await upkeepTargets()).map((target) => target.organizationId)),
];

/**
 * Samples every 30 minutes, external members' end dates hourly, ended DevOps
 * access every 5 minutes, old inbox items nightly, the digest on Mondays,
 * the recovery drill on Sundays.
 */
export const startUpkeepWatch = () => {
	if (started) return;
	started = true;
	void getPlatformDefaults().catch(() => undefined);
	void import("../baseline/watch")
		.then((module) => module.startBaselineWatch())
		.catch(() => undefined);
	scheduleJob("upkeep-samples", "*/30 * * * *", () => {
		void sampleAll().catch(() => undefined);
	});
	scheduleJob("access-external-expiry", "5 * * * *", () => {
		void runExternalExpiry().catch((error) =>
			console.error("[access] external expiry check failed:", error),
		);
	});
	scheduleJob("devops-expiry", "*/5 * * * *", () => {
		void expireDevopsAccess().catch((error) =>
			console.error("[devops] expiry check failed:", error),
		);
	});
	scheduleJob("inbox-prune", "15 3 * * *", () => {
		void pruneInbox().catch(() => undefined);
	});
	scheduleJob("upkeep-digest", "0 8 * * 1", async () => {
		for (const organizationId of await organizations().catch(() => [])) {
			await sendUpkeepDigest(organizationId).catch((error) =>
				console.error("[upkeep] digest failed:", error),
			);
		}
	});
	if (IS_CLOUD) return;
	scheduleJob("upkeep-recovery-drill", "30 4 * * 0", async () => {
		for (const organizationId of await organizations().catch(() => [])) {
			const drill = await runRecoveryDrill({
				organizationId,
				trigger: "schedule",
			}).catch(() => null);
			if (drill) {
				await notifyDrillFailure(organizationId, drill).catch(() => 0);
			}
		}
	});
};
