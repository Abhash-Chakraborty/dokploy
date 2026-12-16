"use client";

import { Link } from "@tanstack/react-router";
import type { inferRouterOutputs } from "@trpc/server";
import { ListTodo, XCircle } from "lucide-react";
import type { AppRouter } from "@/server/api/root";
import { EmptyState } from "~/components/shared/layout";
import { ListSkeleton } from "~/components/shared/skeletons";
import { Button } from "~/components/ui/button";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "~/components/ui/table";
import { useScopedPermissions } from "~/hooks/use-permissions";
import { api } from "~/utils/api";
import { StatusLabel } from "./status-label";

type QueueRow =
	inferRouterOutputs<AppRouter>["deployment"]["queueList"][number];

function formatTs(ts?: number): string {
	if (ts == null) return "—";
	const d = new Date(ts);
	return d.toLocaleString();
}

function getJobLabel(row: QueueRow): string {
	const d = row.data as {
		applicationType?: string;
		applicationId?: string;
		composeId?: string;
		previewDeploymentId?: string;
		titleLog?: string;
		type?: string;
	};
	if (!d) return String(row.id);
	const type = d.applicationType ?? "job";
	const title = d.titleLog ?? "";
	if (title) return title;
	if (d.applicationId) return `Application ${d.applicationId.slice(0, 8)}…`;
	if (d.composeId) return `Compose ${d.composeId.slice(0, 8)}…`;
	if (d.previewDeploymentId)
		return `Preview ${d.previewDeploymentId.slice(0, 8)}…`;
	return `${type} ${String(row.id)}`;
}

export function ShowQueueTable(props: { embedded?: boolean }) {
	const { embedded: _embedded = false } = props;
	const { data: queueList, isLoading } = api.deployment.queueList.useQuery(
		undefined,
		{ refetchInterval: 3000 },
	);
	const { data: isCloud } = api.settings.isCloud.useQuery();
	const utils = api.useUtils();
	const {
		mutateAsync: cancelApplicationDeployment,
		isPending: isCancellingApp,
	} = api.application.cancelDeployment.useMutation({
		onSuccess: () => void utils.deployment.queueList.invalidate(),
	});
	const {
		mutateAsync: cancelComposeDeployment,
		isPending: isCancellingCompose,
	} = api.compose.cancelDeployment.useMutation({
		onSuccess: () => void utils.deployment.queueList.invalidate(),
	});
	const isCancelling = isCancellingApp || isCancellingCompose;

	return (
		<div>
			{isLoading ? (
				<ListSkeleton rowHeight={49} columns={4} />
			) : !queueList?.length ? (
				<EmptyState
					icon={ListTodo}
					title="The queue is empty"
					description="Deployment jobs show up here while they wait or run."
				/>
			) : (
				<div className="overflow-x-auto">
					<Table>
						<TableHeader>
							<TableRow>
								<TableHead className="hidden pl-0 md:table-cell">
									Job ID
								</TableHead>
								<TableHead className="pl-0 md:pl-3">Label</TableHead>
								<TableHead className="hidden sm:table-cell">Type</TableHead>
								<TableHead>State</TableHead>
								<TableHead className="hidden text-right lg:table-cell">
									Added
								</TableHead>
								<TableHead className="hidden text-right lg:table-cell">
									Processed
								</TableHead>
								<TableHead className="hidden text-right md:table-cell">
									Finished
								</TableHead>
								<TableHead className="hidden md:table-cell">Error</TableHead>
								<TableHead className="w-px pr-0">
									<span className="sr-only">Actions</span>
								</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{queueList.map((row) => {
								const d = row.data as Record<string, unknown>;
								const appType = d?.applicationType as string | undefined;
								const pathInfo = row.servicePath;
								const hasLink = pathInfo?.href != null;
								return (
									<TableRow key={String(row.id)}>
										<TableCell className="hidden pl-0 font-mono text-xs text-muted-foreground md:table-cell">
											{String(row.id)}
										</TableCell>
										<TableCell className="max-w-[240px] truncate pl-0 md:pl-3">
											{getJobLabel(row)}
										</TableCell>
										<TableCell className="hidden capitalize text-muted-foreground sm:table-cell">
											{appType ?? row.name ?? "—"}
										</TableCell>
										<TableCell>
											<StatusLabel status={row.state} />
											{row.heldBecause && (
												<p className="mt-0.5 text-xs text-status-restarting">
													Waiting: {row.heldBecause}
												</p>
											)}
										</TableCell>
										<TableCell className="hidden text-right text-xs text-muted-foreground tabular-nums lg:table-cell">
											{formatTs(row.timestamp)}
										</TableCell>
										<TableCell className="hidden text-right text-xs text-muted-foreground tabular-nums lg:table-cell">
											{formatTs(row.processedOn)}
										</TableCell>
										<TableCell className="hidden text-right text-xs text-muted-foreground tabular-nums md:table-cell">
											{formatTs(row.finishedOn)}
										</TableCell>
										<TableCell
											className={`hidden max-w-[200px] truncate text-xs md:table-cell ${row.failedReason ? "text-destructive" : "text-muted-foreground"}`}
										>
											{row.failedReason ??
												(typeof row.data?.buildNote === "string"
													? row.data.buildNote
													: "—")}
										</TableCell>
										<TableCell className="pr-0">
											<div className="flex items-center justify-end gap-1">
												{hasLink && (
													<Button variant="ghost" size="sm" asChild>
														<Link to={pathInfo!.href!}>Open</Link>
													</Button>
												)}
												{isCloud &&
													row.state === "active" &&
													(d?.applicationId != null ||
														d?.composeId != null) && (
														<CancelGate
															serviceId={
																typeof d.applicationId === "string"
																	? d.applicationId
																	: typeof d.composeId === "string"
																		? d.composeId
																		: ""
															}
														>
															<Button
																variant="ghost"
																size="sm"
																className="text-destructive hover:text-destructive"
																disabled={isCancelling}
																onClick={() => {
																	const appId =
																		typeof d.applicationId === "string"
																			? d.applicationId
																			: undefined;
																	const compId =
																		typeof d.composeId === "string"
																			? d.composeId
																			: undefined;
																	if (appId) {
																		void cancelApplicationDeployment({
																			applicationId: appId,
																		});
																	} else if (compId) {
																		void cancelComposeDeployment({
																			composeId: compId,
																		});
																	}
																}}
															>
																<XCircle className="size-4" />
																Cancel
															</Button>
														</CancelGate>
													)}
											</div>
										</TableCell>
									</TableRow>
								);
							})}
						</TableBody>
					</Table>
				</div>
			)}
		</div>
	);
}

// The queue spans every project, so each row checks cancel on its own service.
const CancelGate = ({
	serviceId,
	children,
}: {
	serviceId: string;
	children: React.ReactNode;
}) => {
	const { data: permissions } = useScopedPermissions({ serviceId });
	return permissions?.deployment.cancel ? children : null;
};
