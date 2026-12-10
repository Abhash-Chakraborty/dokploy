import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
	FormActions,
	FormGrid,
	Section,
	SettingRow,
} from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { api, type RouterOutputs } from "~/utils/api";

type Defaults = RouterOutputs["platformDefaults"]["get"];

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
}: {
	id: string;
	min: number;
	value: number;
	onChange: (value: string) => void;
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
		<span className="text-[13px] text-muted-foreground">seconds</span>
	</div>
);

export const PlatformDefaultsForm = () => {
	const utils = api.useUtils();
	const { data } = api.platformDefaults.get.useQuery();
	const save = api.platformDefaults.save.useMutation();
	const [draft, setDraft] = useState<Defaults | null>(null);

	useEffect(() => {
		if (data) setDraft(data);
	}, [data]);

	if (!draft) {
		return (
			<PageContainer>
				<PageHeader title="Defaults" description="Loading…" />
			</PageContainer>
		);
	}

	const dirty = JSON.stringify(draft) !== JSON.stringify(data);
	const number = (value: string) => Number.parseInt(value, 10) || 0;

	return (
		<PageContainer>
			<PageHeader
				title="Defaults"
				description="Values Dokploy uses when you don't pick one. Changing them affects new things only, never what is already running."
			/>

			<Section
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
			</Section>

			<Section
				title="Host images"
				description="Images Dokploy runs on your servers for its own jobs."
			>
				<FormGrid>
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
				</FormGrid>
			</Section>

			<Section
				title="Refresh rates"
				description="How often open pages ask the server for fresh data. Lower is snappier; higher is lighter on a small server."
			>
				<div className="flex flex-col divide-y divide-border/60">
					{REFRESH.map(([key, label, hint]) => (
						<SettingRow
							key={key}
							htmlFor={`refresh-${key}`}
							label={label}
							description={hint}
							control={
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
							}
						/>
					))}
					<SettingRow
						htmlFor="probe-timeout"
						label="Server probe timeout"
						description="How long the Servers page waits for a server before calling it unreachable."
						control={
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
						}
					/>
				</div>
				<FormActions>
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
				</FormActions>
			</Section>
		</PageContainer>
	);
};
