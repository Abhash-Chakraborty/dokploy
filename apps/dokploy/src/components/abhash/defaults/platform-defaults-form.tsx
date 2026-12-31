import { useEffect, useState } from "react";
import { toast } from "sonner";
import { LimitProfiles } from "~/components/abhash/limits/limit-profiles";
import { Bento, FormGrid, SPAN, Tile } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { useShowAfter } from "~/components/shared/skeletons";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Skeleton } from "~/components/ui/skeleton";
import { api, type RouterOutputs } from "~/utils/api";

type Defaults = RouterOutputs["platformDefaults"]["get"];

const NO_REGISTRY = "\u0000none";
const NO_SERVER = "\u0000host";

const DATABASES: [keyof Defaults["databaseImages"], string][] = [
	["postgres", "PostgreSQL"],
	["mysql", "MySQL"],
	["mariadb", "MariaDB"],
	["mongo", "MongoDB"],
	["redis", "Redis"],
	["libsql", "libSQL"],
];

const REFRESH: [keyof Defaults["refresh"], string, string][] = [
	[
		"liveStatusSeconds",
		"Service status",
		"Running, crashed or stopped badges on lists and service pages.",
	],
	["listsSeconds", "Lists", "Deployments, backups and the home page."],
	["logsSeconds", "Live views", "Container pickers and request logs."],
];

const CLEANUP: [keyof Defaults["cleanup"], string, string, string, number][] = [
	[
		"imageAgeHours",
		"Keep unused images for",
		"hours",
		"Older images that no service or container uses are removed. Images of stopped services are always kept.",
		1,
	],
	[
		"buildCacheGb",
		"Build cache size",
		"GB",
		"Cache beyond this is trimmed, oldest first. 0 clears it on every cleanup.",
		0,
	],
	[
		"buildCacheAgeHours",
		"Keep build cache for",
		"hours",
		"Layers not used for this long are dropped even under the size cap.",
		1,
	],
];

const DESCRIPTION =
	"Values Dokploy uses when you don't pick one. Changing them affects new things only, never what is already running.";

const Field = ({
	id,
	label,
	hint,
	children,
}: {
	id: string;
	label: string;
	hint?: string;
	children: React.ReactNode;
}) => (
	<div className="flex min-w-0 flex-col gap-1.5">
		<Label htmlFor={id}>{label}</Label>
		{children}
		{hint && <p className="text-[13px] text-muted-foreground">{hint}</p>}
	</div>
);

const Seconds = ({
	id,
	min,
	value,
	onChange,
	unit = "seconds",
}: {
	id: string;
	min: number;
	value: number;
	onChange: (value: string) => void;
	unit?: string;
}) => (
	<div className="flex items-center gap-2 [&>div]:w-24">
		<Input
			id={id}
			type="number"
			min={min}
			className="w-24 tabular-nums"
			value={value}
			onChange={(event) => onChange(event.target.value)}
		/>
		<span className="text-[13px] text-muted-foreground">{unit}</span>
	</div>
);

export const PlatformDefaultsForm = () => {
	const utils = api.useUtils();
	const { data } = api.platformDefaults.get.useQuery();
	const save = api.platformDefaults.save.useMutation();
	const { data: registries } = api.registry.all.useQuery();
	const { data: servers } = api.server.withSSHKey.useQuery();
	const { data: isCloud } = api.settings.isCloud.useQuery();
	const [draft, setDraft] = useState<Defaults | null>(null);

	useEffect(() => {
		if (data) setDraft(data);
	}, [data]);

	if (!draft) {
		return (
			<PageContainer>
				<PageHeader title="Defaults" description={DESCRIPTION} />
				<DefaultsSkeleton />
			</PageContainer>
		);
	}

	const dirty = JSON.stringify(draft) !== JSON.stringify(data);
	const number = (value: string) => Number.parseInt(value, 10) || 0;

	return (
		<PageContainer>
			<PageHeader title="Defaults" description={DESCRIPTION} />

			<Bento>
				<Tile
					span={7}
					title="New databases"
					description="The image a new database starts from when the image field is left empty."
				>
					<FormGrid>
						{DATABASES.map(([key, label]) => (
							<Field key={key} id={`db-${key}`} label={label}>
								<Input
									id={`db-${key}`}
									className="font-mono text-xs"
									value={draft.databaseImages[key]}
									onChange={(event) =>
										setDraft({
											...draft,
											databaseImages: {
												...draft.databaseImages,
												[key]: event.target.value,
											},
										})
									}
								/>
							</Field>
						))}
					</FormGrid>
				</Tile>

				<Tile
					span={5}
					title="Host images"
					description="Images Dokploy runs on your servers for its own jobs."
				>
					<div className="flex flex-col gap-4">
						<Field
							id="helper-image"
							label="Helper"
							hint="Reads volumes and folders for backups."
						>
							<Input
								id="helper-image"
								className="font-mono text-xs"
								value={draft.helperImage}
								onChange={(event) =>
									setDraft({ ...draft, helperImage: event.target.value })
								}
							/>
						</Field>
						<Field
							id="traefik-image"
							label="Traefik"
							hint="Only for a server that has no Traefik yet. A recreate keeps the running version."
						>
							<Input
								id="traefik-image"
								className="font-mono text-xs"
								placeholder="Dokploy's tested version"
								value={draft.traefikImage ?? ""}
								onChange={(event) =>
									setDraft({
										...draft,
										traefikImage: event.target.value || undefined,
									})
								}
							/>
						</Field>
					</div>
				</Tile>

				<Tile
					span={8}
					title="Cleanup"
					description="How much every Docker cleanup keeps, scheduled or run by hand, on every server, and how big container logs may grow. Volumes are never touched."
				>
					<FormGrid className="@5xl/bento:grid-cols-3">
						{CLEANUP.map(([key, label, unit, hint, min]) => (
							<Field key={key} id={`cleanup-${key}`} label={label} hint={hint}>
								<Seconds
									id={`cleanup-${key}`}
									min={min}
									unit={unit}
									value={draft.cleanup[key]}
									onChange={(value) =>
										setDraft({
											...draft,
											cleanup: { ...draft.cleanup, [key]: number(value) },
										})
									}
								/>
							</Field>
						))}
						<Field
							id="container-log-size"
							label="Container log size"
							hint="Per log file, for services without their own log driver. Applied on the next deploy. 0 leaves logs to Docker."
						>
							<Seconds
								id="container-log-size"
								min={0}
								unit="MB"
								value={draft.containerLogs.maxSizeMb}
								onChange={(value) =>
									setDraft({
										...draft,
										containerLogs: {
											...draft.containerLogs,
											maxSizeMb: number(value),
										},
									})
								}
							/>
						</Field>
						<Field
							id="container-log-files"
							label="Log files kept"
							hint="Rotated files per container. New servers get the same limits at setup."
						>
							<Seconds
								id="container-log-files"
								min={1}
								unit="files"
								value={draft.containerLogs.maxFiles}
								onChange={(value) =>
									setDraft({
										...draft,
										containerLogs: {
											...draft.containerLogs,
											maxFiles: number(value),
										},
									})
								}
							/>
						</Field>
					</FormGrid>
				</Tile>

				<Tile
					span={4}
					title="New services"
					description="What a service uses when its own settings leave it blank."
				>
					<FormGrid>
						<Field
							id="base-domain"
							label="Base domain for new services"
							hint="A service gets <name>.apps.example.com instead of an sslip.io address. Add a wildcard DNS record, or let the domain dialog create one per service."
						>
							<Input
								id="base-domain"
								className="font-mono text-xs"
								placeholder="apps.example.com"
								value={draft.baseDomain ?? ""}
								onChange={(event) =>
									setDraft({
										...draft,
										baseDomain: event.target.value.trim() || undefined,
									})
								}
							/>
						</Field>
						<Field
							id="default-registry"
							label="Registry"
							hint="Builds on another server push here, and rollbacks keep their images here. An app's own registry wins."
						>
							<Select
								value={draft.defaultRegistryId ?? NO_REGISTRY}
								onValueChange={(value) =>
									setDraft({
										...draft,
										defaultRegistryId:
											value === NO_REGISTRY ? undefined : value,
									})
								}
							>
								<SelectTrigger id="default-registry">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value={NO_REGISTRY}>None</SelectItem>
									{registries?.map((registry) => (
										<SelectItem
											key={registry.registryId}
											value={registry.registryId}
										>
											{registry.registryName}
										</SelectItem>
									))}
									{draft.defaultRegistryId &&
										registries &&
										!registries.some(
											(r) => r.registryId === draft.defaultRegistryId,
										) && (
											<SelectItem value={draft.defaultRegistryId}>
												Not available here
											</SelectItem>
										)}
								</SelectContent>
							</Select>
						</Field>
						<Field
							id="default-database-server"
							label="New databases go to"
							hint="Postgres, Redis and the other databases start here unless you pick another server when you create one."
						>
							<Select
								value={draft.defaultDatabaseServerId ?? NO_SERVER}
								onValueChange={(value) =>
									setDraft({
										...draft,
										defaultDatabaseServerId:
											value === NO_SERVER ? undefined : value,
									})
								}
							>
								<SelectTrigger id="default-database-server">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value={NO_SERVER}>
										{isCloud ? "Pick each time" : "Dokploy server"}
									</SelectItem>
									{servers?.map((server) => (
										<SelectItem key={server.serverId} value={server.serverId}>
											{server.name}
										</SelectItem>
									))}
									{draft.defaultDatabaseServerId &&
										servers &&
										!servers.some(
											(s) => s.serverId === draft.defaultDatabaseServerId,
										) && (
											<SelectItem value={draft.defaultDatabaseServerId}>
												Not available here
											</SelectItem>
										)}
								</SelectContent>
							</Select>
						</Field>
					</FormGrid>
				</Tile>

				<Tile
					span={12}
					footer={
						<>
							<Button
								disabled={!dirty}
								isLoading={save.isPending}
								onClick={async () => {
									try {
										await save.mutateAsync(draft);
										await utils.platformDefaults.get.invalidate();
										toast.success("Defaults saved");
									} catch (error) {
										toast.error(
											error instanceof Error ? error.message : "Could not save",
										);
									}
								}}
							>
								Save
							</Button>
							{dirty && (
								<Button variant="ghost" onClick={() => setDraft(data ?? null)}>
									Discard
								</Button>
							)}
						</>
					}
					title="Refresh rates"
					description="How often open pages ask the server for fresh data. Lower is snappier; higher is lighter on a small server."
				>
					<FormGrid className="@5xl/bento:grid-cols-4">
						{REFRESH.map(([key, label, hint]) => (
							<Field key={key} id={`refresh-${key}`} label={label} hint={hint}>
								<Seconds
									id={`refresh-${key}`}
									min={1}
									value={draft.refresh[key]}
									onChange={(value) =>
										setDraft({
											...draft,
											refresh: { ...draft.refresh, [key]: number(value) },
										})
									}
								/>
							</Field>
						))}
						<Field
							id="probe-timeout"
							label="Server probe timeout"
							hint="How long the Servers page waits for a server before calling it unreachable."
						>
							<Seconds
								id="probe-timeout"
								min={3}
								value={draft.fleetProbeTimeoutSeconds}
								onChange={(value) =>
									setDraft({
										...draft,
										fleetProbeTimeoutSeconds: number(value),
									})
								}
							/>
						</Field>
					</FormGrid>
				</Tile>

				<LimitProfiles />
			</Bento>
		</PageContainer>
	);
};

function DefaultsSkeleton() {
	const show = useShowAfter();
	if (!show) return <div aria-busy className="min-h-96" />;
	const tile = (span: string, fields: number, key: string) => (
		<div
			key={key}
			aria-hidden
			className={`flex min-w-0 flex-col gap-3 rounded-xl border border-border/60 p-4 sm:p-5 ${span}`}
		>
			<Skeleton className="h-4 w-32" />
			<Skeleton className="h-3 w-64 max-w-full opacity-70" />
			<div className="mt-2 grid grid-cols-[repeat(auto-fit,minmax(min(100%,17rem),1fr))] gap-4">
				{Array.from({ length: fields }, (_, field) => (
					<div key={field} className="flex flex-col gap-2">
						<Skeleton className="h-3.5 w-24" />
						<Skeleton className="h-9 w-full" />
					</div>
				))}
			</div>
		</div>
	);
	return (
		<Bento>
			<span className="sr-only" role="status">
				Loading defaults
			</span>
			{tile(SPAN[7], 6, "databases")}
			{tile(SPAN[5], 2, "host")}
			{tile(SPAN[12], 4, "refresh")}
		</Bento>
	);
}
