import { Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import { SettingRow, Tile } from "~/components/shared/layout";
import { Button } from "~/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { api, type RouterOutputs } from "~/utils/api";
import { cpuConverter, memoryConverter, showCpu, showMemory } from "./units";

type Profile = RouterOutputs["resourceLimitProfile"]["all"][number];
type Limits = Profile["limits"];
type Kind = keyof Limits;
type Field =
	"memoryLimit" | "memoryReservation" | "cpuLimit" | "cpuReservation";

const NO_PROFILE = "\u0000none";

const KINDS: [Kind, string][] = [
	["application", "Applications"],
	["compose", "Compose"],
	["postgres", "PostgreSQL"],
	["mysql", "MySQL"],
	["mariadb", "MariaDB"],
	["mongo", "MongoDB"],
	["redis", "Redis"],
	["libsql", "libSQL"],
];

const FIELDS: [Field, string, string][] = [
	["memoryLimit", "Memory limit", "MB"],
	["memoryReservation", "Memory reserved", "MB"],
	["cpuLimit", "CPU limit", "cores"],
	["cpuReservation", "CPU reserved", "cores"],
];

const fail = (error: { message: string }) => toast.error(error.message);

const isCpu = (field: Field) => field.startsWith("cpu");
const converterOf = (field: Field) =>
	isCpu(field) ? cpuConverter : memoryConverter;

const summary = (profile: Profile) => {
	const parts = KINDS.flatMap(([kind, label]) => {
		const values = profile.limits[kind];
		const caps = [
			showMemory(values?.memoryLimit),
			showCpu(values?.cpuLimit),
		].filter(Boolean);
		return caps.length ? [`${label} ${caps.join(", ")}`] : [];
	});
	return parts.length ? parts.join(" · ") : "No limits set";
};

/** Typed in MB and cores; kept as text so "0." can be typed on the way to 0.5. */
type Draft = Partial<Record<Kind, Partial<Record<Field, string>>>>;

const toDraft = (limits?: Limits): Draft =>
	Object.fromEntries(
		KINDS.map(([kind]) => [
			kind,
			Object.fromEntries(
				FIELDS.map(([field]) => {
					const raw = limits?.[kind]?.[field];
					return [field, raw ? String(converterOf(field).toValue(raw)) : ""];
				}),
			),
		]),
	);

const fromDraft = (draft: Draft): Limits =>
	Object.fromEntries(
		KINDS.map(([kind]) => [
			kind,
			Object.fromEntries(
				FIELDS.map(([field]) => [
					field,
					converterOf(field).fromValue(Number(draft[kind]?.[field]) || 0) ||
						null,
				]),
			),
		]),
	);

const ProfileDialog = ({ profile }: { profile?: Profile }) => {
	const utils = api.useUtils();
	const [open, setOpen] = useState(false);
	const [name, setName] = useState("");
	const [kind, setKind] = useState<Kind>("application");
	const [draft, setDraft] = useState<Draft>({});
	const create = api.resourceLimitProfile.create.useMutation();
	const update = api.resourceLimitProfile.update.useMutation();

	const save = async () => {
		const values = { name, limits: fromDraft(draft) };
		try {
			if (profile) {
				await update.mutateAsync({
					...values,
					resourceLimitProfileId: profile.resourceLimitProfileId,
				});
			} else {
				await create.mutateAsync(values);
			}
			toast.success(profile ? "Saved" : `${name} created`);
			await utils.resourceLimitProfile.invalidate();
			setOpen(false);
		} catch (error) {
			fail(error as Error);
		}
	};

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (!next) return;
				setName(profile?.name ?? "");
				setDraft(toDraft(profile?.limits));
				setKind("application");
			}}
		>
			<DialogTrigger asChild>
				{profile ? (
					<Button
						variant="ghost"
						size="icon"
						className="size-8 text-muted-foreground"
						aria-label={`Edit ${profile.name}`}
					>
						<Pencil className="size-4" />
					</Button>
				) : (
					<Button variant="outline" size="sm">
						<Plus className="size-4" />
						New profile
					</Button>
				)}
			</DialogTrigger>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>
						{profile ? `Edit ${profile.name}` : "New limit profile"}
					</DialogTitle>
					<DialogDescription>
						The most one service of each kind may use. Leave a field empty for
						no limit. Services pick it up on their next deploy.
					</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-4">
					<div className="flex flex-col gap-1.5">
						<Label htmlFor="limit-profile-name">Name</Label>
						<Input
							id="limit-profile-name"
							value={name}
							placeholder="Small server"
							onChange={(event) => setName(event.target.value)}
						/>
					</div>
					<div className="flex flex-col gap-1.5">
						<Label htmlFor="limit-profile-kind">Kind of service</Label>
						<Select
							value={kind}
							onValueChange={(value) => setKind(value as Kind)}
						>
							<SelectTrigger id="limit-profile-kind">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{KINDS.map(([value, label]) => (
									<SelectItem key={value} value={value}>
										{label}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
					<div className="grid grid-cols-2 gap-3">
						{FIELDS.map(([field, label, unit]) => (
							<div key={field} className="flex min-w-0 flex-col gap-1.5">
								<Label htmlFor={`limit-${field}`}>
									{label} ({unit})
								</Label>
								<Input
									id={`limit-${field}`}
									type="number"
									min={0}
									step={isCpu(field) ? 0.25 : 256}
									placeholder="No limit"
									className="tabular-nums"
									value={draft[kind]?.[field] ?? ""}
									onChange={(event) =>
										setDraft({
											...draft,
											[kind]: { ...draft[kind], [field]: event.target.value },
										})
									}
								/>
							</div>
						))}
					</div>
				</div>
				<DialogFooter>
					<Button
						disabled={!name.trim()}
						isLoading={create.isPending || update.isPending}
						onClick={save}
					>
						{profile ? "Save" : "Create"}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};

/** Ceilings for memory and CPU, set once per server. */
export const LimitProfiles = () => {
	const utils = api.useUtils();
	const { data: isCloud } = api.settings.isCloud.useQuery();
	const { data: profiles } = api.resourceLimitProfile.all.useQuery();
	const { data: targets } = api.resourceLimitProfile.servers.useQuery();
	const refresh = () => utils.resourceLimitProfile.invalidate();
	const remove = api.resourceLimitProfile.remove.useMutation({
		onSuccess: refresh,
		onError: fail,
	});
	const assign = api.resourceLimitProfile.assign.useMutation({
		onSuccess: async () => {
			toast.success("Used from the next deploy");
			await refresh();
		},
		onError: fail,
	});
	const servers = targets
		? [
				...(isCloud
					? []
					: [
							{
								serverId: null,
								name: "Dokploy server",
								resourceLimitProfileId: targets.localResourceLimitProfileId,
							},
						]),
				...targets.servers,
			]
		: [];

	return (
		<Tile
			span={12}
			title="Resource limits"
			description="Cap the memory and CPU a service may take, per server. A service that sets less keeps its own value."
			footer={<ProfileDialog />}
		>
			{profiles?.length === 0 ? (
				<p className="text-[13px] text-muted-foreground">
					No limits yet. Services can use as much as the server has.
				</p>
			) : (
				<div className="grid gap-x-10 @3xl/bento:grid-cols-2">
					<div className="flex flex-col divide-y divide-border/60">
						{profiles?.map((profile) => (
							<SettingRow
								key={profile.resourceLimitProfileId}
								label={profile.name}
								description={summary(profile)}
								control={
									<>
										<ProfileDialog profile={profile} />
										<DialogAction
											title={`Delete ${profile.name}?`}
											description="Servers that use it have no limits from the next deploy."
											type="destructive"
											onClick={() =>
												remove.mutate({
													resourceLimitProfileId:
														profile.resourceLimitProfileId,
												})
											}
										>
											<Button
												variant="ghost"
												size="icon"
												className="size-8 text-muted-foreground hover:text-destructive"
												aria-label={`Delete ${profile.name}`}
											>
												<Trash2 className="size-4" />
											</Button>
										</DialogAction>
									</>
								}
							/>
						))}
					</div>
					<div className="flex flex-col divide-y divide-border/60">
						{servers.map((server) => (
							<SettingRow
								key={server.serverId ?? "local"}
								label={server.name}
								control={
									<Select
										value={server.resourceLimitProfileId ?? NO_PROFILE}
										onValueChange={(value) =>
											assign.mutate({
												serverId: server.serverId,
												resourceLimitProfileId:
													value === NO_PROFILE ? null : value,
											})
										}
									>
										<SelectTrigger
											className="w-44"
											aria-label={`Limits on ${server.name}`}
										>
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											<SelectItem value={NO_PROFILE}>No limits</SelectItem>
											{profiles?.map((profile) => (
												<SelectItem
													key={profile.resourceLimitProfileId}
													value={profile.resourceLimitProfileId}
												>
													{profile.name}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
								}
							/>
						))}
					</div>
				</div>
			)}
		</Tile>
	);
};
