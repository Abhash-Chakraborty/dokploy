import { Link } from "@tanstack/react-router";
import { formatDistanceToNow } from "date-fns";
import { Box, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { DateTooltip } from "~/components/shared/date-tooltip";
import { DialogAction } from "~/components/shared/dialog-action";
import { Bento, EmptyState, StatTile } from "~/components/shared/layout";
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
import { api } from "~/utils/api";
import { SandboxStatusBadge } from "./sandbox-status-badge";

export const formatExpiresIn = (expiresAt: Date | null, status: string) => {
	if (status !== "running" || !expiresAt) return "—";
	if (expiresAt.getTime() <= Date.now()) return "expired";
	return formatDistanceToNow(expiresAt, { addSuffix: true });
};

interface Props {
	serverId?: string;
}

export const ShowSandboxes = ({ serverId }: Props) => {
	const utils = api.useUtils();
	const { data: permissions } = api.user.getPermissions.useQuery();
	const { data: sandboxes, isLoading } = api.sandbox.list.useQuery(
		{ serverId: serverId ?? null },
		{ refetchInterval: 10_000 },
	);
	const { mutateAsync: kill } = api.sandbox.kill.useMutation();

	if (isLoading) {
		return <ListSkeleton rowHeight={53} columns={4} />;
	}

	if (!sandboxes || sandboxes.length === 0) {
		return (
			<EmptyState
				icon={Box}
				title="No sandboxes on this server"
				description="Create one with Create sandbox, or start one through the API."
			/>
		);
	}

	const running = sandboxes.filter((sandbox) => sandbox.status === "running");
	const failed = sandboxes.filter((sandbox) => sandbox.status === "error");
	const cpu = running.reduce((total, sandbox) => total + sandbox.cpu, 0);
	const memoryMb = running.reduce(
		(total, sandbox) => total + sandbox.memoryMb,
		0,
	);

	return (
		<div className="flex flex-col gap-6">
			<Bento>
				<StatTile
					label="Running"
					value={running.length}
					hint={`of ${sandboxes.length} ${sandboxes.length === 1 ? "sandbox" : "sandboxes"}`}
				/>
				<StatTile
					label="vCPU in use"
					value={Math.round(cpu * 10) / 10}
					hint="Reserved by running sandboxes"
				/>
				<StatTile
					label="Memory in use"
					value={
						memoryMb >= 1024
							? `${(memoryMb / 1024).toFixed(1)} GB`
							: `${memoryMb} MB`
					}
					hint="Reserved by running sandboxes"
				/>
				<StatTile
					label="Failed"
					value={
						<span
							className={failed.length > 0 ? "text-status-failed" : undefined}
						>
							{failed.length}
						</span>
					}
				/>
			</Bento>
			<div className="overflow-x-auto">
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead className="pl-0">Name</TableHead>
							<TableHead className="hidden md:table-cell">Image</TableHead>
							<TableHead>Status</TableHead>
							<TableHead className="hidden text-right lg:table-cell">
								CPU / RAM
							</TableHead>
							<TableHead className="hidden text-right sm:table-cell">
								Expires
							</TableHead>
							<TableHead className="hidden text-right lg:table-cell">
								Created
							</TableHead>
							<TableHead className="w-px pr-0">
								<span className="sr-only">Actions</span>
							</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{sandboxes.map((sandbox) => (
							<TableRow key={sandbox.sandboxId}>
								<TableCell className="pl-0 font-medium">
									<Link
										to="/dashboard/sandboxes/$sandboxId"
										params={{ sandboxId: sandbox.sandboxId }}
										className="hover:underline"
									>
										{sandbox.name}
									</Link>
								</TableCell>
								<TableCell className="hidden max-w-[240px] truncate font-mono text-xs text-muted-foreground md:table-cell">
									{sandbox.image}
								</TableCell>
								<TableCell>
									<SandboxStatusBadge status={sandbox.status} />
								</TableCell>
								<TableCell className="hidden text-right tabular-nums lg:table-cell">
									{sandbox.cpu} vCPU / {sandbox.memoryMb} MB
								</TableCell>
								<TableCell className="hidden text-right text-muted-foreground sm:table-cell">
									{formatExpiresIn(sandbox.expiresAt, sandbox.status)}
								</TableCell>
								<TableCell className="hidden text-right lg:table-cell">
									<DateTooltip date={sandbox.createdAt} />
								</TableCell>
								<TableCell className="pr-0 text-right">
									{sandbox.status === "running" &&
										permissions?.sandbox.create && (
											<DialogAction
												title="Kill sandbox"
												description={`The container for "${sandbox.name}" will be stopped and removed.`}
												onClick={async () => {
													await kill({ sandboxId: sandbox.sandboxId })
														.then(() => {
															toast.success("Sandbox killed");
															utils.sandbox.list.invalidate();
														})
														.catch(() =>
															toast.error("Error killing the sandbox"),
														);
												}}
											>
												<Button
													variant="danger"
													size="icon"
													aria-label={`Kill ${sandbox.name}`}
												>
													<Trash2 className="size-4" />
												</Button>
											</DialogAction>
										)}
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			</div>
		</div>
	);
};
