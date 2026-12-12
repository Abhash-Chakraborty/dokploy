import { Hourglass, Loader2 } from "lucide-react";
import { Badge } from "~/components/ui/badge";
import { Switch } from "~/components/ui/switch";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { api } from "~/utils/api";

type ServiceRef = { serviceType: "application" | "compose"; serviceId: string };

export const formatWait = (ms: number | null | undefined) => {
	if (ms === null || ms === undefined) return null;
	const minutes = Math.round(ms / 60_000);
	if (minutes < 1) return "under a minute";
	if (minutes < 60) return `about ${minutes} min`;
	const hours = Math.floor(minutes / 60);
	return `about ${hours} h ${minutes % 60} min`;
};

export const useServiceQueue = ({ serviceType, serviceId }: ServiceRef) =>
	api.deploys.serviceQueue.useQuery(
		{ serviceType, serviceId },
		{ enabled: !!serviceId, refetchInterval: 4000 },
	);

/** "Queued · position 2 · starts in about 4 min", shown while a deploy waits. */
export const QueueBadge = (props: ServiceRef) => {
	const { data } = useServiceQueue(props);
	const waiting = data?.waiting;
	if (!waiting) return null;
	const wait = formatWait(waiting.startsInMs);
	return (
		<TooltipProvider delayDuration={300}>
			<Tooltip>
				<TooltipTrigger asChild>
					<Badge
						variant="blue"
						className="h-6 gap-1.5 px-2 text-xs animate-in fade-in-0 slide-in-from-left-1 duration-200"
					>
						<Hourglass className="size-3" aria-hidden />
						Queued · position {waiting.position}
						{wait && <span className="opacity-80">· starts in {wait}</span>}
					</Badge>
				</TooltipTrigger>
				<TooltipContent className="max-w-64">
					{waiting.heldBecause ??
						(waiting.averageBuildMs
							? `Estimated from this service's recent builds, about ${formatWait(waiting.averageBuildMs)} each.`
							: "No finished builds yet, so there is no estimate.")}
				</TooltipContent>
			</Tooltip>
		</TooltipProvider>
	);
};

/** A row above the deployments list: what is building and what waits. */
export const QueueRow = (props: ServiceRef) => {
	const { data } = useServiceQueue(props);
	if (!data?.waiting && !data?.active) return null;
	const wait = formatWait(data.waiting?.startsInMs);
	return (
		<div className="flex flex-wrap items-center gap-3 rounded-xl border border-blue-500/30 bg-blue-500/5 px-4 py-3 text-sm animate-in fade-in-0 slide-in-from-top-1 duration-200">
			{data.active && (
				<span className="flex items-center gap-2">
					<Loader2 className="size-4 animate-spin text-blue-500" aria-hidden />
					Building now
				</span>
			)}
			{data.waiting && (
				<span className="flex items-center gap-2">
					<Hourglass className="size-4 text-blue-500" aria-hidden />
					Queued · position {data.waiting.position}
					{wait && (
						<span className="text-muted-foreground">· starts in {wait}</span>
					)}
				</span>
			)}
			{data.waiting?.heldBecause && (
				<span className="text-[13px] text-muted-foreground">
					{data.waiting.heldBecause}
				</span>
			)}
			<span className="ml-auto text-[13px] text-muted-foreground">
				A newer deploy replaces the one waiting.
			</span>
		</div>
	);
};

export const StopRunningBuildSetting = ({
	canEdit,
	...props
}: ServiceRef & { canEdit: boolean }) => {
	const utils = api.useUtils();
	const { data, isPending } = api.deploys.serviceSetting.useQuery(props);
	const save = api.deploys.setServiceSetting.useMutation({
		onSuccess: () => utils.deploys.serviceSetting.invalidate(props),
	});
	const id = `stop-running-${props.serviceId}`;
	return (
		<div className="flex items-start gap-3 rounded-xl border border-border/70 px-4 py-3">
			<Switch
				id={id}
				checked={data?.stopRunningBuild ?? false}
				disabled={!canEdit || isPending || save.isPending}
				onCheckedChange={(checked) =>
					save.mutate({ ...props, stopRunningBuild: checked })
				}
			/>
			<label htmlFor={id} className="flex flex-col gap-0.5">
				<span className="text-sm font-medium">
					Also stop a build in progress
				</span>
				<span className="text-[13px] text-muted-foreground">
					When a newer deploy arrives, the build running now stops and the newer
					one starts. The running copy keeps serving until the new one is ready.
				</span>
			</label>
		</div>
	);
};
