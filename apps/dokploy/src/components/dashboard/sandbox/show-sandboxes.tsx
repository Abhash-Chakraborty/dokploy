import { Link } from "@tanstack/react-router";
import { formatDistanceToNow } from "date-fns";
import { Box, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { DateTooltip } from "~/components/shared/date-tooltip";
import { DialogAction } from "~/components/shared/dialog-action";
import { EmptyState } from "~/components/shared/layout";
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
		return (
			<div className="flex items-center gap-2 text-[13px] text-muted-foreground">
				<Loader2 className="size-4 animate-spin" />
				Loading sandboxes…
			</div>
		);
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

	return (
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
	);
};
