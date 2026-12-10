import { Copy, Loader2, Server } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { telemetryProviderIcons } from "~/components/icons/telemetry-provider-icons";
import { AlertBlock } from "~/components/shared/alert-block";
import { DialogAction } from "~/components/shared/dialog-action";
import { EmptyState, Section } from "~/components/shared/layout";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Label } from "~/components/ui/label";
import { api } from "~/utils/api";

type Status = "running" | "not-running" | "stopped" | "unknown";

const statusBadge = (status: Status) => {
	if (status === "running") {
		return <Badge variant="green">Running</Badge>;
	}
	if (status === "not-running") {
		return <Badge variant="yellow">Not running</Badge>;
	}
	if (status === "stopped") {
		return <Badge variant="secondary">Not deployed</Badge>;
	}
	return <Badge variant="destructive">Unreachable</Badge>;
};

export const providerLabel = (provider: { name: string; signals: string[] }) =>
	`${provider.name} (${provider.signals.length === 2 ? "logs and metrics" : provider.signals[0]})`;

export const ShowServers = () => {
	const utils = api.useUtils();
	const [selection, setSelection] = useState<Record<string, string[]>>({});
	const [pendingTarget, setPendingTarget] = useState<string | null>(null);
	const [errors, setErrors] = useState<
		Record<string, { title: string; message: string }>
	>({});

	const { data: providers } = api.telemetryProvider.all.useQuery();
	const { data: targets, isPending } =
		api.telemetryProvider.serverStatus.useQuery(undefined, {
			refetchOnWindowFocus: false,
			staleTime: 30_000,
			trpc: { context: { skipBatch: true } },
		});

	const { mutateAsync: deployOnServer } =
		api.telemetryProvider.deployOnServer.useMutation();
	const { mutateAsync: removeOnServer } =
		api.telemetryProvider.removeOnServer.useMutation();

	const keyOf = (serverId: string | null) => serverId ?? "local";

	// The selection can still hold providers deleted since it was made.
	const idsFor = (serverId: string | null, saved: string[]) => {
		const ids = selection[keyOf(serverId)] ?? saved;
		return providers
			? ids.filter((id) => providers.some((p) => p.telemetryProviderId === id))
			: ids;
	};

	const toggleProvider = (
		serverId: string | null,
		saved: string[],
		telemetryProviderId: string,
	) => {
		const key = keyOf(serverId);
		const current = idsFor(serverId, saved);
		setSelection({
			...selection,
			[key]: current.includes(telemetryProviderId)
				? current.filter((id) => id !== telemetryProviderId)
				: [...current, telemetryProviderId],
		});
	};

	const setError = (
		serverId: string | null,
		error?: { title: string; message: string },
	) =>
		setErrors((prev) => {
			const next = { ...prev };
			if (error) {
				next[keyOf(serverId)] = error;
			} else {
				delete next[keyOf(serverId)];
			}
			return next;
		});

	// The task is still starting right after a deploy, so look again once it had time to come up.
	const refreshStatus = () => {
		utils.telemetryProvider.serverStatus.invalidate();
		setTimeout(() => utils.telemetryProvider.serverStatus.invalidate(), 8_000);
	};

	const handleDeploy = async (serverId: string | null, ids: string[]) => {
		setPendingTarget(keyOf(serverId));
		setError(serverId);
		await deployOnServer({ serverId, providerIds: ids })
			.then(() => {
				toast.success("Vector agent deployed");
				refreshStatus();
			})
			.catch((error) => {
				setError(serverId, {
					title: "Deploy failed",
					message:
						error instanceof Error
							? error.message
							: "Failed to deploy the agent",
				});
				refreshStatus();
			})
			.finally(() => setPendingTarget(null));
	};

	const handleRemove = async (serverId: string | null) => {
		setPendingTarget(keyOf(serverId));
		setError(serverId);
		await removeOnServer({ serverId })
			.then(() => {
				toast.success("Vector agent removed");
				setSelection((prev) => ({ ...prev, [keyOf(serverId)]: [] }));
				refreshStatus();
			})
			.catch((error) => {
				setError(serverId, {
					title: "Remove failed",
					message:
						error instanceof Error
							? error.message
							: "Failed to remove the agent",
				});
				refreshStatus();
			})
			.finally(() => setPendingTarget(null));
	};

	const hasProviders = (providers?.length ?? 0) > 0;
	const visibleTargets = hasProviders
		? targets
		: targets?.filter(
				(target) =>
					target.telemetryProviderIds.length > 0 ||
					target.status === "running" ||
					target.status === "not-running",
			);

	return (
		<Section
			title="Servers"
			description="Pick the providers each server ships to, then deploy its Vector agent. cAdvisor runs next to the agent on 127.0.0.1:4510 when metrics are shipped. Services deployed before this was set up need a redeploy before their logs and container metrics ship."
		>
			{isPending ? (
				<div className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
					<Loader2 className="size-4 animate-spin" />
					Checking servers…
				</div>
			) : !hasProviders && !visibleTargets?.length ? (
				<EmptyState
					icon={Server}
					title="Nothing to ship to yet"
					description="Add a provider above first, then deploy the agent on your servers here."
				/>
			) : (
				<div className="flex flex-col divide-y divide-border/70 border-y border-border/70">
					{visibleTargets?.map((target) => {
						const key = keyOf(target.serverId);
						const saved = target.telemetryProviderIds;
						const ids = idsFor(target.serverId, saved);
						const isBusy = pendingTarget === key;
						const agentDeployed = target.status !== "stopped";
						const hasEnabledSelected = ids.some(
							(id) =>
								providers?.find((p) => p.telemetryProviderId === id)?.enabled,
						);

						return (
							<div key={key} className="flex flex-col gap-3 py-4">
								<div className="flex items-start justify-between gap-4">
									<div className="flex min-w-0 flex-col gap-0.5">
										<span className="text-sm font-medium">{target.name}</span>
										{target.ipAddress && (
											<span className="font-mono text-[13px] text-muted-foreground">
												{target.ipAddress}
											</span>
										)}
									</div>
									<div className="flex items-center gap-2">
										{statusBadge(target.status as Status)}
										{agentDeployed && (
											<DialogAction
												title="Remove the Vector agent"
												description="This server stops shipping logs and metrics until you deploy it again. Continue?"
												type="destructive"
												onClick={() => handleRemove(target.serverId)}
											>
												<Button variant="ghost" size="sm" isLoading={isBusy}>
													Remove
												</Button>
											</DialogAction>
										)}
									</div>
								</div>

								<div className="flex flex-col gap-2">
									{hasProviders && (
										<span className="text-[13px] text-muted-foreground">
											Providers
										</span>
									)}
									<div className="flex flex-col gap-2">
										{providers?.map((provider) => {
											const ProviderIcon =
												telemetryProviderIcons[
													provider.providerType as keyof typeof telemetryProviderIcons
												];
											return (
												<div
													key={provider.telemetryProviderId}
													className={`flex flex-row items-center gap-2 text-sm ${
														provider.enabled ? "" : "opacity-60"
													}`}
												>
													<Checkbox
														id={`${key}-${provider.telemetryProviderId}`}
														disabled={
															!provider.enabled &&
															!ids.includes(provider.telemetryProviderId)
														}
														checked={ids.includes(provider.telemetryProviderId)}
														onCheckedChange={() =>
															toggleProvider(
																target.serverId,
																saved,
																provider.telemetryProviderId,
															)
														}
													/>
													{ProviderIcon && (
														<ProviderIcon className="size-4 shrink-0" />
													)}
													<Label
														htmlFor={`${key}-${provider.telemetryProviderId}`}
														className={`font-normal ${
															provider.enabled
																? "cursor-pointer"
																: "cursor-not-allowed"
														}`}
													>
														{providerLabel(provider)}
													</Label>
													{!provider.enabled && (
														<Badge variant="secondary">Disabled</Badge>
													)}
												</div>
											);
										})}
									</div>
								</div>

								{errors[key] && (
									<AlertBlock type="error" className="items-start">
										<div className="flex w-full flex-col gap-2">
											<span className="font-medium">{errors[key].title}</span>
											<pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-md bg-background/50 p-2 font-mono text-xs">
												{errors[key].message}
											</pre>
											<Button
												variant="ghost"
												size="sm"
												className="w-fit"
												onClick={() => {
													navigator.clipboard.writeText(
														errors[key]?.message ?? "",
													);
													toast.success("Error copied");
												}}
											>
												<Copy className="size-3.5" />
												Copy
											</Button>
										</div>
									</AlertBlock>
								)}

								{hasProviders && (
									<div className="flex flex-wrap items-center gap-3">
										<Button
											size="sm"
											isLoading={isBusy}
											disabled={!hasEnabledSelected}
											onClick={() => handleDeploy(target.serverId, ids)}
										>
											{agentDeployed || saved.length > 0
												? "Redeploy"
												: "Deploy"}
										</Button>
										{ids.length > 0 && !hasEnabledSelected && (
											<span className="text-[13px] text-muted-foreground">
												Every selected provider is disabled, so nothing would
												ship.
											</span>
										)}
									</div>
								)}
							</div>
						);
					})}

					{visibleTargets?.length === 0 && (
						<EmptyState
							icon={Server}
							title="No servers yet"
							description="Add a server to ship its logs and metrics."
						/>
					)}
				</div>
			)}
		</Section>
	);
};
