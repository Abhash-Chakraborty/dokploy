import { useState } from "react";
import { toast } from "sonner";
import { api, type RouterOutputs } from "~/utils/api";

export type ComposeAnalysisView = RouterOutputs["composeHelp"]["analyze"];
export type ComposeAnalysisOk = Extract<ComposeAnalysisView, { state: "ok" }>;

export const useComposeAnalysis = (composeId: string) => {
	const utils = api.useUtils();
	const query = api.composeHelp.analyze.useQuery(
		{ composeId },
		{ refetchOnWindowFocus: false, staleTime: 30_000 },
	);
	const [fetching, setFetching] = useState(false);

	// Fetching clones the repository again, so it only runs when asked.
	const fetchRepository = async () => {
		setFetching(true);
		try {
			const result = await utils.composeHelp.analyze.fetch({
				composeId,
				fetch: true,
			});
			utils.composeHelp.analyze.setData({ composeId }, result);
			if (result.state === "missing") {
				toast.error("The Compose file isn't in the repository at that path");
			}
		} catch (error) {
			toast.error(
				error instanceof Error
					? error.message
					: "Couldn't fetch the repository",
			);
		} finally {
			setFetching(false);
		}
	};

	return { ...query, fetchRepository, fetching };
};
