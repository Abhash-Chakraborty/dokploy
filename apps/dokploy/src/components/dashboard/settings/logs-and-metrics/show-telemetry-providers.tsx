import { Loader2, ScrollText, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { telemetryProviderIcons } from "~/components/icons/telemetry-provider-icons";
import { DialogAction } from "~/components/shared/dialog-action";
import { EmptyState } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { api } from "~/utils/api";
import { HandleTelemetryProvider } from "./handle-telemetry-provider";

interface TelemetryProviderRowProps {
	provider: {
		telemetryProviderId: string;
		name: string;
		enabled: boolean;
		providerType: string;
		signals: string[];
	};
	typeLabel: string;
	canEdit: boolean;
	canDelete: boolean;
	onDeleted: () => void;
}

const TelemetryProviderRow = ({
	provider,
	typeLabel,
	canEdit,
	canDelete,
	onDeleted,
}: TelemetryProviderRowProps) => {
	const { mutateAsync, isPending: isRemoving } =
		api.telemetryProvider.remove.useMutation();
	const ProviderIcon =
		telemetryProviderIcons[
			provider.providerType as keyof typeof telemetryProviderIcons
		];

	return (
		<div className="flex min-h-14 items-center justify-between gap-4 py-2">
			<div className="flex min-w-0 items-center gap-3">
				<div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted">
					{ProviderIcon && <ProviderIcon className="size-4" />}
				</div>
				<div className="flex min-w-0 flex-col gap-0.5">
					<span className="flex flex-wrap items-center gap-2 text-sm font-medium">
						{provider.name}
						<Badge variant={provider.enabled ? "green" : "secondary"}>
							{provider.enabled ? "Enabled" : "Disabled"}
						</Badge>
						{provider.signals.includes("logs") && (
							<Badge variant="blue">Logs</Badge>
						)}
						{provider.signals.includes("metrics") && (
							<Badge variant="orange">Metrics</Badge>
						)}
					</span>
					<span className="text-[13px] text-muted-foreground">{typeLabel}</span>
				</div>
			</div>

			<div className="flex shrink-0 items-center gap-1">
				{canEdit && (
					<HandleTelemetryProvider
						telemetryProviderId={provider.telemetryProviderId}
					/>
				)}

				{canDelete && (
					<DialogAction
						title="Delete provider"
						description="Are you sure you want to delete this provider? Every agent shipping to it is re-applied without it, and removed if nothing is left."
						type="destructive"
						onClick={async () => {
							await mutateAsync({
								telemetryProviderId: provider.telemetryProviderId,
							})
								.then((result) => {
									if (result.warning) {
										toast.warning("Provider deleted", {
											description: result.warning,
										});
									} else {
										toast.success(
											"Provider deleted — the agents that used it were re-applied",
										);
									}
									onDeleted();
								})
								.catch(() => {
									toast.error("Error deleting provider");
								});
						}}
					>
						<Button
							aria-label="Delete"
							variant="ghost"
							size="icon"
							className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
							isLoading={isRemoving}
						>
							<Trash2 className="size-4" />
						</Button>
					</DialogAction>
				)}
			</div>
		</div>
	);
};

export const ShowTelemetryProviders = () => {
	const utils = api.useUtils();
	const { data, isPending, refetch } = api.telemetryProvider.all.useQuery();
	const { data: availableTypes } =
		api.telemetryProvider.availableTypes.useQuery();
	const { data: permissions } = api.user.getPermissions.useQuery();
	const providerListLabel = availableTypes?.length
		? ` (${availableTypes.map((t) => t.label).join(", ")})`
		: "";

	return (
		<PageContainer>
			<PageHeader
				title="Logs and metrics"
				description={`Ship container logs and host and container metrics to an external provider${providerListLabel}. Add one here, choose what it sends, then deploy the Vector agent on the servers below.`}
				actions={
					permissions?.telemetryProvider.create ? (
						<HandleTelemetryProvider />
					) : undefined
				}
			/>
			{isPending ? (
				<div className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
					<Loader2 className="size-4 animate-spin" />
					Loading…
				</div>
			) : data?.length === 0 ? (
				<EmptyState
					icon={ScrollText}
					title="No providers yet"
					description="Add a provider to start shipping logs and metrics off your servers."
				/>
			) : (
				<div className="flex flex-col divide-y divide-border/70 border-y border-border/70">
					{data?.map((provider) => (
						<TelemetryProviderRow
							key={provider.telemetryProviderId}
							provider={provider}
							typeLabel={
								availableTypes?.find((t) => t.type === provider.providerType)
									?.label ?? provider.providerType
							}
							canEdit={!!permissions?.telemetryProvider.create}
							canDelete={!!permissions?.telemetryProvider.delete}
							onDeleted={() => {
								refetch();
								utils.telemetryProvider.serverStatus.invalidate();
							}}
						/>
					))}
				</div>
			)}
		</PageContainer>
	);
};
