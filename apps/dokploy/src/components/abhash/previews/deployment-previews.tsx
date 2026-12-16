import { keepPreviousData } from "@tanstack/react-query";
import { createContext, type ReactNode, useContext, useMemo } from "react";
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";
import type { PreviewRow } from "./format";
import { PreviewThumb, thumbSize } from "./preview-thumb";

type DeploymentLike = {
	deploymentId: string;
	status?: string | null;
	finishedAt?: string | Date | null;
};

// A capture starts after the deploy finishes and waits for the site to answer.
// Captures retry for about four minutes while the app starts.
const CAPTURE_WINDOW_MS = 6 * 60 * 1000;
const MAX_IDS = 200;

export function useDeploymentPreviews(deployments: DeploymentLike[]) {
	const key = deployments
		.slice(0, MAX_IDS)
		.map((d) => d.deploymentId)
		.join(",");
	const deploymentIds = useMemo(() => (key ? key.split(",") : []), [key]);
	const recentlyFinished = deployments.some(
		(d) =>
			d.status === "done" &&
			d.finishedAt &&
			Date.now() - new Date(d.finishedAt).getTime() < CAPTURE_WINDOW_MS,
	);

	const { data } = api.previews.forDeployments.useQuery(
		{ deploymentIds },
		{
			enabled: deploymentIds.length > 0,
			placeholderData: keepPreviousData,
			refetchInterval: (query) =>
				recentlyFinished ||
				query.state.data?.some((row) => row.status === "pending")
					? 5000
					: false,
		},
	);

	return useMemo(
		() => new Map((data ?? []).map((row) => [row.deploymentId, row])),
		[data],
	);
}

const PreviewsContext = createContext<Map<string, PreviewRow> | null>(null);

export function DeploymentPreviews({
	deployments,
	children,
}: {
	deployments: DeploymentLike[];
	children: ReactNode;
}) {
	const rows = useDeploymentPreviews(deployments);
	return (
		<PreviewsContext.Provider value={rows}>{children}</PreviewsContext.Provider>
	);
}

// Holds the space once any visible row has a capture, so the rows line up.
export function DeploymentThumb({
	deploymentId,
	rows: given,
	className,
}: {
	deploymentId: string;
	rows?: Map<string, PreviewRow>;
	className?: string;
}) {
	const provided = useContext(PreviewsContext);
	const rows = given ?? provided;
	const row = rows?.get(deploymentId);
	if (row) {
		const earlier =
			"earlier" in row && row.earlier
				? { row: row.earlier as PreviewRow, reason: row.error }
				: undefined;
		return <PreviewThumb row={row} earlier={earlier} className={className} />;
	}
	if (rows && rows.size > 0) {
		return (
			<span
				aria-hidden
				className={cn("block shrink-0", thumbSize, className)}
			/>
		);
	}
	return null;
}
