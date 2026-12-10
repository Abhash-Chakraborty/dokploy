import { Loader2, LockIcon, MoreHorizontal } from "lucide-react";
import { toast } from "sonner";
import { DateTooltip } from "~/components/shared/date-tooltip";
import { DialogAction } from "~/components/shared/dialog-action";
import { EmptyState, SectionHeader } from "~/components/shared/layout";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "~/components/ui/table";
import { api } from "~/utils/api";
import { AddNode } from "./add-node";
import { ShowNodeData } from "./show-node-data";

interface Props {
	serverId?: string;
}

export const ShowNodes = ({ serverId }: Props) => {
	const { data, isPending, refetch } = api.cluster.getNodes.useQuery({
		serverId,
	});
	const { data: registry } = api.registry.all.useQuery();
	const { data: permissions } = api.user.getPermissions.useQuery();

	const { mutateAsync: deleteNode } = api.cluster.removeWorker.useMutation();

	const haveAtLeastOneRegistry = !!(registry && registry?.length > 0);
	return (
		<div className="flex w-full flex-col gap-4">
			<SectionHeader
				title="Nodes"
				description="The managers and workers in this Swarm cluster."
				actions={
					haveAtLeastOneRegistry && permissions?.server.create ? (
						<AddNode serverId={serverId} />
					) : undefined
				}
			/>
			<div>
				{isPending ? (
					<div className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
						<Loader2 className="size-4 animate-spin" />
						Loading…
					</div>
				) : haveAtLeastOneRegistry ? (
					<div>
						<Table className="[&_td:first-child]:pl-0 [&_th:first-child]:pl-0">
							<TableHeader>
								<TableRow>
									<TableHead>Hostname</TableHead>
									<TableHead>Status</TableHead>
									<TableHead>Role</TableHead>
									<TableHead>Availability</TableHead>
									<TableHead>Engine version</TableHead>
									<TableHead>Created</TableHead>
									<TableHead className="w-12">
										<span className="sr-only">Actions</span>
									</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{data?.map((node) => {
									const isManager = node.Spec.Role === "manager";
									return (
										<TableRow key={node.ID}>
											<TableCell className="font-medium">
												{node.Description.Hostname}
											</TableCell>
											<TableCell>{node.Status.State}</TableCell>
											<TableCell>
												<Badge variant={isManager ? "default" : "secondary"}>
													{node?.Spec?.Role}
												</Badge>
											</TableCell>
											<TableCell>{node.Spec.Availability}</TableCell>
											<TableCell className="font-mono text-[13px]">
												{node?.Description.Engine.EngineVersion}
											</TableCell>
											<TableCell>
												<DateTooltip date={node.CreatedAt} className="text-sm">
													Created{" "}
												</DateTooltip>
											</TableCell>
											<TableCell className="text-right">
												<DropdownMenu>
													<DropdownMenuTrigger asChild>
														<Button variant="ghost" size="icon">
															<span className="sr-only">Open menu</span>
															<MoreHorizontal className="h-4 w-4" />
														</Button>
													</DropdownMenuTrigger>
													<DropdownMenuContent align="end">
														<DropdownMenuLabel>Actions</DropdownMenuLabel>
														<ShowNodeData data={node} />
														{!node?.ManagerStatus?.Leader &&
															permissions?.server.delete && (
																<DialogAction
																	title="Delete node"
																	description="Are you sure you want to delete this node from the cluster?"
																	type="destructive"
																	onClick={async () => {
																		await deleteNode({
																			nodeId: node.ID,
																			serverId,
																		})
																			.then(() => {
																				refetch();
																				toast.success("Node deleted");
																			})
																			.catch(() => {
																				toast.error("Error deleting node");
																			});
																	}}
																>
																	<DropdownMenuItem
																		onSelect={(e) => e.preventDefault()}
																	>
																		Delete
																	</DropdownMenuItem>
																</DialogAction>
															)}
													</DropdownMenuContent>
												</DropdownMenu>
											</TableCell>
										</TableRow>
									);
								})}
							</TableBody>
						</Table>
					</div>
				) : (
					<EmptyState
						icon={LockIcon}
						title="Add a registry first"
						description="Nodes pull images from a Docker registry, such as Docker Hub or DigitalOcean's. Add one under Docker registries, then add nodes here."
					/>
				)}
			</div>
		</div>
	);
};
