import { IS_CLOUD } from "../../../constants";
import { checkAllBaselineDrift, runBaselineRollout } from "./service";

const shared = globalThis as unknown as { __abhashBaselineWatch?: boolean };

/**
 * In this process rather than the job engine, so servers get the baseline
 * and the hourly drift check whether or not background jobs are on. The
 * rollout waits a little so startup and migrations finish first.
 */
export const startBaselineWatch = () => {
	if (IS_CLOUD || shared.__abhashBaselineWatch) return;
	shared.__abhashBaselineWatch = true;
	setTimeout(() => {
		void runBaselineRollout().catch((error) =>
			console.error("[baseline] rollout failed:", error),
		);
	}, 90_000).unref();
	setInterval(() => {
		void checkAllBaselineDrift().catch(() => undefined);
	}, 60 * 60_000).unref();
};
