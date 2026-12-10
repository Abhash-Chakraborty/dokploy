import { Rss, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import { InfoTooltip } from "~/components/shared/info-tooltip";
import { EmptyState } from "~/components/shared/layout";
import { Button } from "~/components/ui/button";
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "~/components/ui/card";
import { api } from "~/utils/api";
import { HandlePorts } from "./handle-ports";

interface Props {
	applicationId: string;
}

export const ShowPorts = ({ applicationId }: Props) => {
	const { data, refetch } = api.application.one.useQuery(
		{
			applicationId,
		},
		{ enabled: !!applicationId },
	);

	const { mutateAsync: deletePort, isPending: isRemoving } =
		api.port.delete.useMutation();

	return (
		<Card>
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					Ports
					<InfoTooltip content="Redeploy after adding, editing or deleting a port to apply it." />
				</CardTitle>
				<CardDescription>
					Publish container ports directly on the host.
				</CardDescription>
				<CardAction>
					{data && data?.ports.length > 0 && (
						<HandlePorts applicationId={applicationId}>Add port</HandlePorts>
					)}
				</CardAction>
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				{data?.ports.length === 0 ? (
					<EmptyState
						icon={Rss}
						title="No ports published"
						description="Publish a container port on the host to reach it without a domain."
						action={
							<HandlePorts applicationId={applicationId}>Add port</HandlePorts>
						}
					/>
				) : (
					<div className="flex flex-col">
						<div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_5rem] gap-4 border-b border-border/70 pb-2 text-xs font-medium text-muted-foreground">
							<span>Published port</span>
							<span>Target port</span>
							<span>Protocol</span>
							<span>Mode</span>
							<span className="sr-only">Actions</span>
						</div>
						<div className="flex flex-col divide-y divide-border/70">
							{data?.ports.map((port) => (
								<div
									key={port.portId}
									className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_5rem] items-center gap-4 py-2.5"
								>
									<span className="font-mono text-[13px] tabular-nums">
										{port.publishedPort}
									</span>
									<span className="font-mono text-[13px] tabular-nums">
										{port.targetPort}
									</span>
									<span className="text-[13px] uppercase text-muted-foreground">
										{port.protocol}
									</span>
									<span className="text-[13px] capitalize text-muted-foreground">
										{port?.publishMode}
									</span>
									<div className="flex flex-row justify-end gap-1">
										<HandlePorts
											applicationId={applicationId}
											portId={port.portId}
										/>
										<DialogAction
											title="Delete port"
											description="Are you sure you want to delete this port?"
											type="destructive"
											onClick={async () => {
												await deletePort({
													portId: port.portId,
												})
													.then(() => {
														refetch();
														toast.success("Port deleted successfully");
													})
													.catch(() => {
														toast.error("Error deleting port");
													});
											}}
										>
											<Button
												variant="ghost"
												size="icon"
												className="hover:text-destructive"
												aria-label="Delete port"
												isLoading={isRemoving}
											>
												<Trash2 className="size-4" />
											</Button>
										</DialogAction>
									</div>
								</div>
							))}
						</div>
					</div>
				)}
			</CardContent>
		</Card>
	);
};
