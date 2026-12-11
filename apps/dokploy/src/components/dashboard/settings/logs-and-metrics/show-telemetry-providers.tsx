import { ScrollText, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { telemetryProviderIcons } from "~/components/icons/telemetry-provider-icons";
import { DialogAction } from "~/components/shared/dialog-action";
import { Bento, EmptyState } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { api } from "~/utils/api";
import { RecordGridSkeleton, RecordTile } from "../record-tile";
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
		<RecordTile
			media={
				<div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted">
					{ProviderIcon && <ProviderIcon className="size-4" />}
				</div>
			}
			title={provider.name}
			meta={typeLabel}
			actions={
				<>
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
				</>
			}
		>
			<div className="mt-auto flex flex-wrap items-center gap-1.5">
				<Badge variant={provider.enabled ? "green" : "secondary"}>
					{provider.enabled ? "Enabled" : "Disabled"}
				</Badge>
				{provider.signals.includes("logs") && (
					<Badge variant="blue">Logs</Badge>
				)}
				{provider.signals.includes("metrics") && (
					<Badge variant="orange">Metrics</Badge>
				)}
			</div>
		</RecordTile>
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
				<RecordGridSkeleton tileHeight={102} />
			) : data?.length === 0 ? (
				<EmptyState
					icon={ScrollText}
					title="No providers yet"
					description="Add a provider to start shipping logs and metrics off your servers."
				/>
			) : (
				<Bento>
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
				</Bento>
			)}
		</PageContainer>
	);
};
