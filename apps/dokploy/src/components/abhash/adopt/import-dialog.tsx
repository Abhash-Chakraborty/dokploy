import { useNavigate } from "@tanstack/react-router";
import { AlertTriangle, PackagePlus } from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { KeyValue, KeyValueList } from "~/components/shared/layout";
import { Button } from "~/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "~/components/ui/dialog";
import { Label } from "~/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Skeleton } from "~/components/ui/skeleton";
import { api } from "~/utils/api";
import type { AdoptTarget } from "./adopt-page";

const Mono = ({ values, empty }: { values: string[]; empty: string }) =>
	values.length === 0 ? (
		<span className="text-muted-foreground">{empty}</span>
	) : (
		<span className="flex min-w-0 flex-col gap-0.5 font-mono text-xs">
			{values.map((value) => (
				<span key={value} className="truncate" title={value}>
					{value}
				</span>
			))}
		</span>
	);

const PreviewSkeleton = () => (
	<div className="flex flex-col gap-2.5" aria-busy>
		{[60, 80, 45, 70, 55].map((width) => (
			<div key={width} className="flex gap-6">
				<Skeleton className="h-3.5 w-24" />
				<Skeleton className="h-3.5" style={{ width: `${width}%` }} />
			</div>
		))}
	</div>
);

export const ImportDialog = ({
	serverId,
	target,
	onClose,
}: {
	serverId: string;
	target: AdoptTarget | null;
	onClose: () => void;
}) => {
	const navigate = useNavigate();
	const utils = api.useUtils();
	const [environmentId, setEnvironmentId] = useState("");
	const { data: projects } = api.project.all.useQuery(undefined, {
		enabled: !!target,
	});
	const preview = api.adopt.preview.useQuery(
		{ serverId, kind: target?.kind ?? "", name: target?.name ?? "" },
		{ enabled: !!target, retry: false, refetchOnWindowFocus: false },
	);
	const create = api.adopt.import.useMutation();
	if (!target) return null;

	const projectId = projects?.find((project) =>
		project.environments?.some(
			(environment) => environment.environmentId === environmentId,
		),
	)?.projectId;
	const plan = preview.data;

	let rows: ReactNode = null;
	if (plan?.kind === "compose") {
		rows = (
			<KeyValueList>
				<KeyValue label="Creates">Compose service {plan.name}</KeyValue>
				<KeyValue label="Compose file">
					{plan.source === "file"
						? plan.configFiles.join(", ")
						: "Rebuilt from the containers"}
				</KeyValue>
				<KeyValue label="Services">
					<Mono
						values={plan.services.map(
							(service) => `${service.name}: ${service.image}`,
						)}
						empty="None"
					/>
				</KeyValue>
				<KeyValue label="Ports">
					<Mono
						values={plan.services.flatMap((service) =>
							service.ports.map((port) => `${service.name} ${port}`),
						)}
						empty="No published ports"
					/>
				</KeyValue>
				<KeyValue label="Volumes reused">
					<Mono
						values={plan.reusedVolumes.map(
							(volume) => `${volume.key} → ${volume.name}`,
						)}
						empty="No named volumes"
					/>
				</KeyValue>
				<KeyValue label="Env variables">
					{plan.envCount > 0
						? `${plan.envCount} from ${plan.source === "file" ? ".env" : "the containers"}, stored encrypted`
						: "None"}
				</KeyValue>
			</KeyValueList>
		);
	} else if (plan?.kind === "container") {
		rows = (
			<KeyValueList>
				<KeyValue label="Creates">Application {plan.name}</KeyValue>
				<KeyValue label="Image">
					<span className="truncate font-mono text-xs">{plan.image}</span>
				</KeyValue>
				<KeyValue label="Ports">
					<Mono
						values={plan.ports.map(
							(port) =>
								`${port.publishedPort}→${port.targetPort}/${port.protocol}`,
						)}
						empty="No published ports"
					/>
				</KeyValue>
				<KeyValue label="Volumes">
					<Mono
						values={plan.mounts.map((mount) =>
							mount.type === "volume"
								? `${mount.volumeName} → ${mount.mountPath}`
								: `${mount.hostPath} → ${mount.mountPath}`,
						)}
						empty="No volumes"
					/>
				</KeyValue>
				<KeyValue label="Env variables">
					{plan.envCount > 0
						? `${plan.envCount} set on the container, stored encrypted`
						: "Only the image's own"}
				</KeyValue>
				<KeyValue label="Restart">{plan.restartPolicy ?? "Default"}</KeyValue>
				{(plan.command || plan.args) && (
					<KeyValue label="Command">
						<span className="truncate font-mono text-xs">
							{[plan.command, ...(plan.args ?? [])].filter(Boolean).join(" ")}
						</span>
					</KeyValue>
				)}
			</KeyValueList>
		);
	}

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>Import {target.label}</DialogTitle>
					<DialogDescription>
						Creates a Dokploy service that runs the same thing. The original
						keeps running; nothing is stopped or deployed until you switch over.
					</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-4">
					<div className="flex flex-col gap-1.5">
						<Label>Project and environment</Label>
						<Select value={environmentId} onValueChange={setEnvironmentId}>
							<SelectTrigger>
								<SelectValue placeholder="Choose where the service goes" />
							</SelectTrigger>
							<SelectContent>
								{projects?.flatMap((project) =>
									(project.environments ?? []).map((environment) => (
										<SelectItem
											key={environment.environmentId}
											value={environment.environmentId}
										>
											{project.name} / {environment.name}
										</SelectItem>
									)),
								)}
							</SelectContent>
						</Select>
					</div>
					<div className="flex flex-col gap-3 rounded-lg border border-border/70 bg-muted/20 p-4">
						<p className="text-sm font-medium">What will be created</p>
						{preview.isPending && <PreviewSkeleton />}
						{preview.error && (
							<p className="text-[13px] text-status-failed">
								{preview.error.message}
							</p>
						)}
						{rows}
					</div>
					{plan && plan.notes.length > 0 && (
						<ul className="flex flex-col gap-1.5">
							{plan.notes.map((note) => (
								<li
									key={note}
									className="flex items-start gap-2 text-[13px] text-muted-foreground"
								>
									<AlertTriangle
										className="mt-0.5 size-3.5 shrink-0 text-amber-500"
										aria-hidden
									/>
									{note}
								</li>
							))}
						</ul>
					)}
				</div>
				<DialogFooter>
					<Button variant="ghost" onClick={onClose}>
						Cancel
					</Button>
					<Button
						isLoading={create.isPending}
						disabled={!plan || !environmentId || !projectId}
						onClick={async () => {
							if (!projectId) return;
							await create
								.mutateAsync({
									serverId,
									kind: target.kind,
									name: target.name,
									projectId,
									environmentId,
								})
								.then(async (result) => {
									toast.success(
										`Imported as ${result.appName}. Switch over when you're ready.`,
										{
											action: {
												label: "Open",
												onClick: () =>
													result.serviceType === "compose"
														? navigate({
																to: "/dashboard/project/$projectId/environment/$environmentId/services/compose/$composeId",
																params: {
																	projectId: result.projectId,
																	environmentId: result.environmentId,
																	composeId: result.serviceId,
																},
															})
														: navigate({
																to: "/dashboard/project/$projectId/environment/$environmentId/services/application/$applicationId",
																params: {
																	projectId: result.projectId,
																	environmentId: result.environmentId,
																	applicationId: result.serviceId,
																},
															}),
											},
										},
									);
									await utils.adopt.list.invalidate();
									setEnvironmentId("");
									onClose();
								})
								.catch((error) => toast.error(error.message));
						}}
					>
						<PackagePlus className="size-4" />
						Import
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};
