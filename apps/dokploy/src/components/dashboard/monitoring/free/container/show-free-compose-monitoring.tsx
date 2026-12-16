import { useEffect, useState } from "react";
import { toast } from "sonner";
import { badgeStateColor } from "~/components/dashboard/application/logs/show";
import { SectionHeader } from "~/components/shared/layout";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Label } from "~/components/ui/label";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectLabel,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Skeleton } from "~/components/ui/skeleton";
import { usePermissions } from "~/hooks/use-permissions";
import { api } from "~/utils/api";
import { ContainerFreeMonitoring } from "./show-free-container-monitoring";

interface Props {
	appName: string;
	serverId?: string;
	appType: "stack" | "docker-compose";
	serviceId?: string;
}

export const ComposeFreeMonitoring = ({
	appName,
	appType = "stack",
	serverId,
	serviceId,
}: Props) => {
	const { data, isPending } = api.docker.getContainersByAppNameMatch.useQuery(
		{
			appName: appName,
			appType,
			serverId,
		},
		{
			enabled: !!appName,
		},
	);

	const [containerAppName, setContainerAppName] = useState<
		string | undefined
	>();

	const [containerId, setContainerId] = useState<string | undefined>();

	const { data: permissions } = usePermissions();
	const { mutateAsync: restart, isPending: isRestarting } =
		api.serviceScope.containerAction.useMutation();

	useEffect(() => {
		if (data && data?.length > 0) {
			setContainerAppName(data[0]?.name);
			setContainerId(data[0]?.containerId);
		}
	}, [data]);

	return (
		<div className="flex flex-col gap-4">
			<SectionHeader
				title="Monitoring"
				description="Live usage of this compose's containers."
			/>
			<div className="flex flex-col gap-1.5">
				<Label htmlFor="monitoring-container">Container</Label>
				<div className="flex items-center gap-2">
					<Select
						onValueChange={(value) => {
							setContainerAppName(value);
							setContainerId(
								data?.find((container) => container.name === value)
									?.containerId,
							);
						}}
						value={containerAppName}
					>
						<SelectTrigger
							id="monitoring-container"
							className="w-full sm:max-w-md"
						>
							{isPending ? (
								<Skeleton
									aria-label="Loading containers"
									className="h-4 w-48"
								/>
							) : (
								<SelectValue placeholder="Select a container" />
							)}
						</SelectTrigger>
						<SelectContent>
							<SelectGroup>
								{data?.map((container) => (
									<SelectItem
										key={container.containerId}
										value={container.name}
									>
										{container.name} ({container.containerId}){" "}
										<Badge variant={badgeStateColor(container.state)}>
											{container.state}
										</Badge>
									</SelectItem>
								))}
								<SelectLabel>Containers ({data?.length})</SelectLabel>
							</SelectGroup>
						</SelectContent>
					</Select>
					{permissions?.deployment.create && serviceId && (
						<Button
							isLoading={isRestarting}
							onClick={async () => {
								if (!containerId) return;
								toast.success(`Restarting container ${containerAppName}`);
								await restart({
									composeId: serviceId,
									containerId,
									action: "restart",
								})
									.then(() => {
										toast.success("Container restarted");
									})
									.catch((error) => {
										toast.error(error.message);
									});
							}}
						>
							Restart
						</Button>
					)}
				</div>
			</div>
			<ContainerFreeMonitoring
				appName={containerAppName || ""}
				appType={appType}
				serviceId={serviceId}
				hideHeader
			/>
		</div>
	);
};
