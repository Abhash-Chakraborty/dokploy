import { ExternalLink, Wrench } from "lucide-react";
import { toast } from "sonner";
import { CloudflareIcon } from "~/components/icons/dns-provider-icons";
import { DialogAction } from "~/components/shared/dialog-action";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { api } from "~/utils/api";
import { type HostDnsStatus, recordWhere, StateBadge } from "./host-dns-status";

const detail = (status: HostDnsStatus) => {
	const zone = status.zone;
	if (!zone) return "";
	const unreachable = status.record?.privateAddresses ?? [];
	if (unreachable.length > 0) {
		return `${status.host} points at ${unreachable.join(", ")}, a private address that the internet can't reach.${status.targetMessage ? ` ${status.targetMessage}` : ` Point it at ${status.target}.`}`;
	}
	if (status.targetMessage) return status.targetMessage;
	switch (status.record?.state) {
		case "matches":
			return `${status.host} points at ${status.target} in ${zone.zoneName}.`;
		case "wildcard":
			return `${status.record.wildcard?.name} points at ${status.target}.`;
		case "elsewhere":
			return `${status.host} points at ${recordWhere(status)}, not ${status.target}.`;
		case "missing":
			return `${zone.zoneName} has no record for ${status.host}.`;
		default:
			return `${status.host} is in ${zone.zoneName}.`;
	}
};

/** The provider-side record for a domain row, with a one-click fix. */
export const DomainDnsChip = ({ domainId }: { domainId: string }) => {
	const utils = api.useUtils();
	const { data: status, isPending } = api.dnsSetup.domainStatus.useQuery(
		{ domainId },
		{ staleTime: 60_000, retry: false },
	);
	const fix = api.dnsSetup.fixDomain.useMutation({
		onSuccess: async (result) => {
			if (result.ok) {
				toast.success(
					result.changed
						? `DNS record in ${result.zone} points at ${result.ip}`
						: "The record was already right",
				);
			} else {
				toast.warning(result.warning);
			}
			await utils.dnsSetup.invalidate();
		},
		onError: (error) => toast.error(error.message),
	});

	if (isPending) return <Skeleton className="h-5 w-20 rounded-md" />;
	if (!status?.zone) return null;

	const state = status.record?.state;
	const canFix =
		!status.targetIssue &&
		status.access.create &&
		(state === "missing" || (state === "elsewhere" && status.access.update));

	return (
		<span className="inline-flex items-center gap-1">
			<TooltipProvider>
				<Tooltip>
					<TooltipTrigger asChild>
						<span className="inline-flex">
							{status.record ? (
								<StateBadge status={status} />
							) : (
								<Badge variant="blank">{status.zone.zoneName}</Badge>
							)}
						</span>
					</TooltipTrigger>
					<TooltipContent className="max-w-xs">
						<p>{detail(status)}</p>
					</TooltipContent>
				</Tooltip>
			</TooltipProvider>
			{canFix &&
				(state === "elsewhere" ? (
					<DialogAction
						title={`Point ${status.host} at this server?`}
						description={`It points at ${recordWhere(status)} today. This replaces that record in ${status.zone.zoneName} with an A record for ${status.target}, so whatever it points at now stops getting this traffic.`}
						type="destructive"
						onClick={() => fix.mutate({ domainId, overwrite: true })}
					>
						<Button variant="ghost" size="xs" isLoading={fix.isPending}>
							<Wrench className="size-3" />
							Fix
						</Button>
					</DialogAction>
				) : (
					<Button
						variant="ghost"
						size="xs"
						isLoading={fix.isPending}
						onClick={() => fix.mutate({ domainId })}
					>
						<Wrench className="size-3" />
						Fix
					</Button>
				))}
			{!canFix &&
				(state === "missing" || state === "elsewhere" || !status.record) &&
				status.zone.dashboardUrl && (
					<Button variant="ghost" size="xs" asChild>
						<a
							href={status.zone.dashboardUrl}
							target="_blank"
							rel="noopener noreferrer"
						>
							<CloudflareIcon className="size-3.5 text-orange-500" />
							Open
							<ExternalLink className="size-3" />
						</a>
					</Button>
				)}
		</span>
	);
};
