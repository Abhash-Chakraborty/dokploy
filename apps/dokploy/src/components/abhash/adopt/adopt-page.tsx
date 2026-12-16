import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import {
	ArrowRightLeft,
	Container,
	ExternalLink,
	HardDrive,
	KeyRound,
	PackageCheck,
	PackagePlus,
	Plug,
	RotateCcw,
	ServerCrash,
	Trash2,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import {
	Bento,
	EmptyState,
	SectionHeader,
	StatTile,
	Tile,
} from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { TileSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Skeleton } from "~/components/ui/skeleton";
import { api, type RouterOutputs } from "~/utils/api";
import { ImportDialog } from "./import-dialog";

type AdoptList = RouterOutputs["adopt"]["list"];
type Item = AdoptList["containers"][number];
type Project = AdoptList["projects"][number];
type ImportRecord = AdoptList["imports"][number];

export type AdoptTarget = {
	kind: "compose" | "container";
	name: string;
	label: string;
};

const LOCAL = "local";

const plural = (count: number, noun: string) =>
	`${count} ${noun}${count === 1 ? "" : "s"}`;

const portLabel = (port: Item["ports"][number]) =>
	`${port.hostIp && port.hostIp !== "0.0.0.0" && port.hostIp !== "::" ? `${port.hostIp}:` : ""}${port.hostPort}→${port.containerPort}${port.protocol === "udp" ? "/udp" : ""}`;

const mountLabel = (mount: Item["mounts"][number]) =>
	mount.type === "volume"
		? `${mount.anonymous ? `${mount.name?.slice(0, 12)}…` : mount.name} → ${mount.destination}`
		: `${mount.source} → ${mount.destination}`;

const stateVariant = (state: string) =>
	state === "running"
		? "green"
		: state === "exited" || state === "dead"
			? "outline"
			: "yellow";

const Facts = ({
	icon: Icon,
	label,
	values,
	empty,
}: {
	icon: typeof HardDrive;
	label: string;
	values: string[];
	empty: string;
}) => (
	<div className="flex min-w-0 items-start gap-2 text-[13px] leading-5">
		<Icon
			className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
			aria-label={label}
		/>
		{values.length === 0 ? (
			<span className="text-muted-foreground">{empty}</span>
		) : (
			<span className="flex min-w-0 flex-wrap gap-x-3 gap-y-0.5 font-mono text-xs leading-5">
				{values.map((value) => (
					<span key={value} className="truncate" title={value}>
						{value}
					</span>
				))}
			</span>
		)}
	</div>
);

const ContainerFacts = ({ item }: { item: Item }) => (
	<>
		<Facts
			icon={Plug}
			label="Ports"
			values={item.ports.map(portLabel)}
			empty="No published ports"
		/>
		<Facts
			icon={HardDrive}
			label="Volumes"
			values={item.mounts
				.filter((mount) => mount.type === "volume" || mount.type === "bind")
				.map(mountLabel)}
			empty="No volumes"
		/>
		<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-muted-foreground">
			<span className="flex items-center gap-1.5">
				<KeyRound className="size-3.5" aria-hidden />
				{plural(item.envCount, "env variable")}
			</span>
			<span>restart {item.restartPolicy}</span>
			{item.networks.length > 0 && <span>{item.networks.join(", ")}</span>}
		</div>
	</>
);

const ImportActions = ({
	record,
	target,
	onImport,
}: {
	record?: ImportRecord;
	target: AdoptTarget;
	onImport: (target: AdoptTarget) => void;
}) => {
	const utils = api.useUtils();
	const switchOver = api.adopt.switchOver.useMutation();
	const removeOriginals = api.adopt.removeOriginals.useMutation();

	if (!record) {
		return (
			<Button variant="outline" size="sm" onClick={() => onImport(target)}>
				<PackagePlus className="size-4" />
				Import
			</Button>
		);
	}

	const serviceLink =
		record.serviceType === "compose" ? (
			<Link
				to="/dashboard/project/$projectId/environment/$environmentId/services/compose/$composeId"
				params={{
					projectId: record.projectId,
					environmentId: record.environmentId,
					composeId: record.serviceId,
				}}
				className="inline-flex items-center gap-1 font-medium hover:underline"
			>
				{record.serviceName}
				<ExternalLink className="size-3" aria-hidden />
			</Link>
		) : (
			<Link
				to="/dashboard/project/$projectId/environment/$environmentId/services/application/$applicationId"
				params={{
					projectId: record.projectId,
					environmentId: record.environmentId,
					applicationId: record.serviceId,
				}}
				className="inline-flex items-center gap-1 font-medium hover:underline"
			>
				{record.serviceName}
				<ExternalLink className="size-3" aria-hidden />
			</Link>
		);

	if (record.status === "switched") {
		return (
			<div className="flex w-full flex-col gap-2">
				<p className="text-[13px] text-muted-foreground">
					Now managed as {serviceLink}. The old{" "}
					{record.stopped.length === 1 ? "container is" : "containers are"}{" "}
					stopped, not removed.
				</p>
				<div>
					<DialogAction
						title="Remove the old containers?"
						description={`This runs docker rm on the ${plural(record.stopped.length, "stopped original")} and nothing else. Volumes and bind-mounted folders stay, so the managed copy keeps its data. You can't undo this.`}
						type="destructive"
						onClick={async () => {
							await removeOriginals
								.mutateAsync({ importId: record.id })
								.then(async (result) => {
									toast.success(
										result.removed.length > 0
											? `Removed ${result.removed.join(", ")}`
											: "The old containers were already gone",
									);
									await utils.adopt.list.invalidate();
								})
								.catch((error) => toast.error(error.message));
						}}
					>
						<Button
							variant="ghost"
							size="sm"
							className="text-muted-foreground hover:text-destructive"
							isLoading={removeOriginals.isPending}
						>
							<Trash2 className="size-4" />
							Remove the old containers
						</Button>
					</DialogAction>
				</div>
			</div>
		);
	}

	return (
		<div className="flex w-full flex-col gap-2">
			<p className="text-[13px] text-muted-foreground">
				Imported as {serviceLink}. Nothing has been stopped or deployed yet.
			</p>
			{record.lastError && (
				<p className="text-[13px] text-status-failed">
					Last switch-over failed: {record.lastError}
				</p>
			)}
			<div>
				<DialogAction
					title="Switch over to the Dokploy copy?"
					description="This stops the original (it is not removed), deploys the managed copy on the same volumes and ports, and starts the original again if the deploy fails. The service is unreachable for the few seconds in between."
					type="default"
					onClick={async () => {
						const id = toast.loading("Stopping the original and deploying…");
						await switchOver
							.mutateAsync({ importId: record.id })
							.then(async (result) => {
								if (result.ok) {
									toast.success(
										"Switched over. The old containers are stopped, not removed.",
										{ id },
									);
								} else if (result.restored) {
									toast.error(
										`The deploy failed, so the original is running again. ${result.error ?? ""}`,
										{ id },
									);
								} else {
									toast.error(
										`The deploy failed and the original could not be started again: ${result.restoreError ?? result.error}. Start it with docker start.`,
										{ id, duration: 20_000 },
									);
								}
								await utils.adopt.list.invalidate();
							})
							.catch((error) => toast.error(error.message, { id }));
					}}
				>
					<Button size="sm" isLoading={switchOver.isPending}>
						<ArrowRightLeft className="size-4" />
						Switch over
					</Button>
				</DialogAction>
			</div>
		</div>
	);
};

const ItemTile = ({
	title,
	description,
	state,
	children,
	footer,
	span,
}: {
	title: ReactNode;
	description: ReactNode;
	state: ReactNode;
	children: ReactNode;
	footer: ReactNode;
	span: 4 | 6;
}) => (
	<Tile
		span={span}
		title={<span className="truncate">{title}</span>}
		description={description}
		actions={state}
		footer={footer}
	>
		{children}
	</Tile>
);

const ProjectTile = ({
	project,
	record,
	onImport,
}: {
	project: Project;
	record?: ImportRecord;
	onImport: (target: AdoptTarget) => void;
}) => (
	<ItemTile
		span={6}
		title={project.project}
		description={
			<span className="font-mono text-xs">
				{project.configFiles[0] ??
					project.workingDir ??
					"No compose file found"}
			</span>
		}
		state={
			<Badge variant={project.running > 0 ? "green" : "outline"}>
				{project.running} of {project.containers.length} running
			</Badge>
		}
		footer={
			<ImportActions
				record={record}
				target={{
					kind: "compose",
					name: project.project,
					label: project.project,
				}}
				onImport={onImport}
			/>
		}
	>
		<div className="flex flex-col divide-y divide-border/60">
			{project.containers.map((item) => (
				<div key={item.id} className="flex flex-col gap-1.5 py-2.5 first:pt-0">
					<div className="flex min-w-0 items-center gap-2">
						<span className="truncate text-sm font-medium">
							{item.service ?? item.name}
						</span>
						<span className="truncate font-mono text-xs text-muted-foreground">
							{item.image}
						</span>
						<Badge
							variant={stateVariant(item.state)}
							className="ml-auto text-[10px]"
						>
							{item.state}
						</Badge>
					</div>
					<ContainerFacts item={item} />
				</div>
			))}
		</div>
	</ItemTile>
);

const ContainerTile = ({
	item,
	record,
	onImport,
}: {
	item: Item;
	record?: ImportRecord;
	onImport: (target: AdoptTarget) => void;
}) => (
	<ItemTile
		span={6}
		title={item.name}
		description={<span className="font-mono text-xs">{item.image}</span>}
		state={<Badge variant={stateVariant(item.state)}>{item.state}</Badge>}
		footer={
			<ImportActions
				record={record}
				target={{ kind: "container", name: item.id, label: item.name }}
				onImport={onImport}
			/>
		}
	>
		<ContainerFacts item={item} />
	</ItemTile>
);

const ServerPicker = ({
	value,
	onChange,
}: {
	value: string;
	onChange: (value: string) => void;
}) => {
	// Servers this person may use, with an SSH key and not build-only; people
	// without server:read get names only, so status is checked when present.
	const { data: servers } = api.server.withSSHKey.useQuery();
	const { data: isCloud } = api.settings.isCloud.useQuery();
	const usable = (servers ?? []).filter(
		(server) => !("serverStatus" in server) || server.serverStatus === "active",
	);
	return (
		<Select value={value} onValueChange={onChange}>
			<SelectTrigger className="w-auto min-w-44" aria-label="Server">
				<SelectValue placeholder="Pick a server" />
			</SelectTrigger>
			<SelectContent>
				{!isCloud && <SelectItem value={LOCAL}>Dokploy host</SelectItem>}
				{usable.map((server) => (
					<SelectItem key={server.serverId} value={server.serverId}>
						{server.name}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
};

export const AdoptPage = () => {
	const navigate = useNavigate();
	const { server } = useSearch({ from: "/dashboard/adopt" });
	const { data: isCloud } = api.settings.isCloud.useQuery();
	const serverId = server ?? (isCloud ? undefined : LOCAL);
	const [target, setTarget] = useState<AdoptTarget | null>(null);
	const { data, isPending, isFetching, error, refetch } =
		api.adopt.list.useQuery(
			{ serverId },
			{ enabled: !!serverId, refetchOnWindowFocus: false, retry: false },
		);

	const recordFor = (kind: AdoptTarget["kind"], names: string[]) =>
		data?.imports.find(
			(record) => record.kind === kind && names.includes(record.source),
		);
	const loading = !!serverId && isPending;
	const stat = (value?: number) =>
		loading || value === undefined ? (
			<Skeleton className="my-1.5 h-5 w-10" />
		) : (
			value
		);
	const nothing =
		!!data && data.projects.length === 0 && data.containers.length === 0;

	return (
		<PageContainer>
			<PageHeader
				title="Adopt containers"
				description="Bring containers and compose projects started by hand under Dokploy, on the same volumes and ports."
				actions={
					<>
						<ServerPicker
							value={serverId ?? ""}
							onChange={(value) =>
								navigate({ to: "/dashboard/adopt", search: { server: value } })
							}
						/>
						<Button
							variant="ghost"
							size="sm"
							onClick={() => refetch()}
							isLoading={isFetching && !isPending}
							disabled={!serverId}
						>
							<RotateCcw className="size-4" />
							Rescan
						</Button>
					</>
				}
			/>
			<Bento>
				<StatTile
					label="Compose projects"
					value={stat(data?.stats.projects)}
					hint="Started with docker compose up"
				/>
				<StatTile
					label="Standalone containers"
					value={stat(data?.stats.containers)}
					hint="Started with docker run"
				/>
				<StatTile
					label="Running"
					value={stat(data?.stats.running)}
					hint={
						data ? `of ${data.stats.total} not managed by Dokploy` : undefined
					}
				/>
				<StatTile
					label="Already managed"
					value={stat(data?.stats.managed)}
					hint="Dokploy services and its own containers"
				/>
			</Bento>

			{!serverId && (
				<EmptyState
					icon={Container}
					title="Pick a server"
					description="Choose the server to scan for containers Dokploy did not start."
				/>
			)}

			{error && (
				<EmptyState
					icon={ServerCrash}
					title="Could not read this server's containers"
					description={error.message}
					action={
						<Button variant="outline" size="sm" onClick={() => refetch()}>
							Try again
						</Button>
					}
				/>
			)}

			{loading && (
				<Bento>
					{[0, 1, 2, 3].map((tile) => (
						<TileSkeleton key={tile} span={6} lines={4} />
					))}
				</Bento>
			)}

			{nothing && (
				<EmptyState
					icon={PackageCheck}
					title="Everything on this server is already managed by Dokploy"
					description="No container here was started outside Dokploy. When one is, it shows up here and you can import it."
					hints={[
						"This page lists containers and compose projects that Dokploy did not create, leaving out its own services and infrastructure.",
						"Import creates a Dokploy service with the same image, env, ports and volumes. Nothing is stopped yet.",
						"Switch over stops the original, deploys the managed copy on the same volumes, and starts the original again if the deploy fails.",
						"The old containers stay stopped until you remove them, so you can go back by starting them.",
					]}
				/>
			)}

			{data && data.projects.length > 0 && (
				<section className="flex flex-col gap-4">
					<SectionHeader
						title="Compose projects"
						description="Imported as a compose service. The compose file is kept and pointed at the volumes the project already uses."
					/>
					<Bento>
						{data.projects.map((project) => (
							<ProjectTile
								key={project.project}
								project={project}
								record={recordFor("compose", [project.project])}
								onImport={setTarget}
							/>
						))}
					</Bento>
				</section>
			)}

			{data && data.containers.length > 0 && (
				<section className="flex flex-col gap-4">
					<SectionHeader
						title="Standalone containers"
						description="Imported as an application that runs the same image with the same env, ports and volumes."
					/>
					<Bento>
						{data.containers.map((item) => (
							<ContainerTile
								key={item.id}
								item={item}
								record={recordFor("container", [item.name, item.id])}
								onImport={setTarget}
							/>
						))}
					</Bento>
				</section>
			)}

			<ImportDialog
				serverId={serverId ?? LOCAL}
				target={target}
				onClose={() => setTarget(null)}
			/>
		</PageContainer>
	);
};
