import {
	CheckCircle2,
	CircleDashed,
	Loader2,
	PackageOpen,
	XCircle,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { AlertBlock } from "~/components/shared/alert-block";
import { DialogAction } from "~/components/shared/dialog-action";
import { EmptyState, StatTile } from "~/components/shared/layout";
import { ListSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "~/components/ui/dialog";
import { Label } from "~/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { cn } from "~/lib/utils";
import { api, type RouterOutputs } from "~/utils/api";

type Evacuation = NonNullable<RouterOutputs["fleet"]["evacuation"]>;
type EvacuationItem = Evacuation["items"][number];
type ServerService = RouterOutputs["server"]["getServices"][number];

const LOCAL_SERVER = "dokploy";
const ACTIVE = new Set(["queued", "running"]);
const RECENT_MS = 24 * 60 * 60_000;

const TYPE_LABEL: Record<string, string> = {
	application: "Application",
	compose: "Compose",
	postgres: "Postgres",
	mysql: "MySQL",
	mariadb: "MariaDB",
	mongo: "MongoDB",
	redis: "Redis",
	libsql: "libSQL",
};

const keyOf = (type: string, id: string) => `${type}:${id}`;

const groupByProject = <T extends { projectName: string }>(rows: T[]) => {
	const groups = new Map<string, T[]>();
	for (const row of rows) {
		const list = groups.get(row.projectName) ?? [];
		list.push(row);
		groups.set(row.projectName, list);
	}
	return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
};

const STATUS: Record<
	EvacuationItem["status"],
	{ label: string; icon: ReactNode }
> = {
	waiting: {
		label: "Waiting",
		icon: <CircleDashed className="size-4 text-muted-foreground" />,
	},
	moving: {
		label: "Moving",
		icon: <Loader2 className="size-4 animate-spin text-blue-500" />,
	},
	done: {
		label: "Done",
		icon: <CheckCircle2 className="size-4 text-green-500" />,
	},
	failed: {
		label: "Failed",
		icon: <XCircle className="size-4 text-red-500" />,
	},
};

interface Props {
	serverId: string;
	serverName: string;
	children: ReactNode;
}

export const MoveAllServices = ({ serverId, serverName, children }: Props) => {
	const [open, setOpen] = useState(false);
	const [showForm, setShowForm] = useState(false);
	const utils = api.useUtils();

	const evacuation = api.fleet.evacuation.useQuery(
		{ serverId },
		{
			enabled: open,
			refetchInterval: (query) =>
				query.state.data && ACTIVE.has(query.state.data.status) ? 2_000 : false,
		},
	);
	const run = evacuation.data;
	const active = !!run && ACTIVE.has(run.status);
	const recent =
		!!run?.finishedAt &&
		Date.now() - new Date(run.finishedAt).getTime() < RECENT_MS;
	const showRun = !!run && (active || (recent && !showForm));

	const wasActive = useRef(false);
	useEffect(() => {
		if (wasActive.current && !active) {
			utils.server.getServices.invalidate({ serverId });
			utils.server.all.invalidate();
		}
		wasActive.current = active;
	}, [active, serverId, utils]);

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (!next) setShowForm(false);
			}}
		>
			<DialogTrigger asChild>{children}</DialogTrigger>
			<DialogContent
				className="sm:max-w-2xl"
				onCloseAutoFocus={(e) => e.preventDefault()}
			>
				<DialogHeader>
					<DialogTitle>Move all services</DialogTitle>
					<DialogDescription>
						Moves each service on {serverName} with its volumes, mounts and
						settings to another server, one at a time, and deploys it there.
					</DialogDescription>
				</DialogHeader>
				{evacuation.isPending ? (
					<ListSkeleton rowHeight={44} columns={2} />
				) : showRun ? (
					<EvacuationProgress
						run={run}
						active={active}
						onClose={() => setOpen(false)}
						onAgain={() => setShowForm(true)}
					/>
				) : (
					<EvacuationForm
						serverId={serverId}
						serverName={serverName}
						onCancel={() => setOpen(false)}
						onStarted={async () => {
							setShowForm(false);
							await evacuation.refetch();
						}}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
};

const EvacuationForm = ({
	serverId,
	serverName,
	onCancel,
	onStarted,
}: {
	serverId: string;
	serverName: string;
	onCancel: () => void;
	onStarted: () => Promise<void>;
}) => {
	const { data: isCloud } = api.settings.isCloud.useQuery();
	const { data: servers } = api.server.withSSHKey.useQuery();
	const { data: services, isPending } = api.server.getServices.useQuery({
		serverId,
	});
	const evacuate = api.fleet.evacuate.useMutation();
	const [target, setTarget] = useState("");
	const [removeSourceData, setRemoveSourceData] = useState(false);
	const [unchecked, setUnchecked] = useState<Set<string>>(new Set());

	const targets = [
		...(isCloud ? [] : [{ serverId: LOCAL_SERVER, name: "Dokploy server" }]),
		...(servers ?? [])
			.filter(
				(server) =>
					server.serverId !== serverId &&
					(!("serverStatus" in server) || server.serverStatus === "active"),
			)
			.map((server) => ({ serverId: server.serverId, name: server.name })),
	];
	const groups = useMemo(() => groupByProject(services ?? []), [services]);
	const picked = (services ?? []).filter(
		(service) => !unchecked.has(keyOf(service.type, service.id)),
	);
	const targetName = targets.find((t) => t.serverId === target)?.name;

	const toggle = (rows: ServerService[], checked: boolean) =>
		setUnchecked((current) => {
			const next = new Set(current);
			for (const row of rows) {
				const key = keyOf(row.type, row.id);
				if (checked) next.delete(key);
				else next.add(key);
			}
			return next;
		});

	const checkState = (rows: ServerService[]) => {
		const off = rows.filter((row) => unchecked.has(keyOf(row.type, row.id)));
		if (off.length === 0) return true;
		return off.length === rows.length ? false : "indeterminate";
	};

	const start = async () => {
		try {
			const result = await evacuate.mutateAsync({
				serverId,
				targetServerId: target === LOCAL_SERVER ? null : target,
				removeSourceData,
				services: picked.map((service) => ({
					serviceType: service.type,
					serviceId: service.id,
				})),
			});
			toast.success(
				result.approvalId
					? "Waiting for approval"
					: `Moving ${picked.length} service${picked.length === 1 ? "" : "s"}`,
			);
			await onStarted();
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Could not start");
		}
	};

	if (isPending) return <ListSkeleton rowHeight={44} columns={2} />;

	if (!services || services.length === 0) {
		return (
			<EmptyState
				icon={PackageOpen}
				title="Nothing to move"
				description={`${serverName} runs no applications, compose stacks or databases.`}
				hints={[
					"New services land on the server you pick when you create them.",
					"To use this server for databases only, set it under Settings > Defaults.",
				]}
			/>
		);
	}

	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-col gap-1.5">
				<Label htmlFor="evacuate-target">Move to</Label>
				<Select value={target} onValueChange={setTarget}>
					<SelectTrigger id="evacuate-target">
						<SelectValue placeholder="Pick a server" />
					</SelectTrigger>
					<SelectContent>
						{targets.map((t) => (
							<SelectItem key={t.serverId} value={t.serverId}>
								{t.name}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</div>

			<div className="flex flex-col gap-2">
				<div className="flex items-center justify-between">
					<Label className="flex items-center gap-2 font-normal">
						<Checkbox
							checked={checkState(services)}
							onCheckedChange={(checked) => toggle(services, checked === true)}
							aria-label="Select all services"
						/>
						<span className="text-sm font-medium">Services</span>
					</Label>
					<span className="text-[13px] text-muted-foreground tabular-nums">
						{picked.length} of {services.length} picked
					</span>
				</div>
				<div className="flex max-h-72 flex-col gap-3 overflow-y-auto rounded-lg border p-3">
					{groups.map(([project, rows]) => (
						<div key={project} className="flex flex-col gap-1">
							<Label className="flex items-center gap-2 font-normal">
								<Checkbox
									checked={checkState(rows)}
									onCheckedChange={(checked) => toggle(rows, checked === true)}
									aria-label={`Select all in ${project}`}
								/>
								<span className="text-[13px] font-medium text-muted-foreground">
									{project}
								</span>
							</Label>
							{rows.map((service) => (
								<Label
									key={keyOf(service.type, service.id)}
									className="flex items-center gap-2 rounded-md py-1.5 pl-6 font-normal hover:bg-muted/40"
								>
									<Checkbox
										checked={!unchecked.has(keyOf(service.type, service.id))}
										onCheckedChange={(checked) =>
											toggle([service], checked === true)
										}
									/>
									<span className="truncate text-sm">{service.name}</span>
									<Badge variant="outline" className="text-xs">
										{TYPE_LABEL[service.type]}
									</Badge>
									<span className="ml-auto truncate text-xs text-muted-foreground">
										{service.environmentName}
									</span>
								</Label>
							))}
						</div>
					))}
				</div>
			</div>

			<Label className="flex items-center gap-2 font-normal">
				<Checkbox
					checked={removeSourceData}
					onCheckedChange={(checked) => setRemoveSourceData(checked === true)}
				/>
				Remove data from the old server after each move
			</Label>

			<AlertBlock type="warning">
				Each service stops while its data copies, then starts on the new server.
				Databases are down for that time. A move that fails puts its service
				back on {serverName} and the rest carry on.
			</AlertBlock>

			<DialogFooter>
				<Button variant="outline" onClick={onCancel}>
					Cancel
				</Button>
				<DialogAction
					title={`Move ${picked.length} service${picked.length === 1 ? "" : "s"} to ${targetName ?? "the new server"}?`}
					type="default"
					description={
						removeSourceData
							? `Each service stops on ${serverName}, its data is copied, it is deployed on ${targetName}, and its volumes on ${serverName} are deleted.`
							: `Each service stops on ${serverName}, its data is copied, and it is deployed on ${targetName}. The old volumes stay on ${serverName}.`
					}
					onClick={start}
				>
					<Button
						disabled={!target || picked.length === 0}
						isLoading={evacuate.isPending}
					>
						Move {picked.length} service{picked.length === 1 ? "" : "s"}
					</Button>
				</DialogAction>
			</DialogFooter>
		</div>
	);
};

const EvacuationProgress = ({
	run,
	active,
	onClose,
	onAgain,
}: {
	run: Evacuation;
	active: boolean;
	onClose: () => void;
	onAgain: () => void;
}) => {
	const count = (status: EvacuationItem["status"]) =>
		run.items.filter((item) => item.status === status).length;
	const groups = groupByProject(run.items);

	return (
		<div className="flex flex-col gap-4">
			<div className="grid grid-cols-3 gap-3">
				<StatTile
					label="Moved"
					value={count("done")}
					hint={`of ${run.items.length}`}
				/>
				<StatTile
					label="Left"
					value={count("waiting") + count("moving")}
					hint={
						run.status === "queued"
							? "Queued"
							: active
								? "In progress"
								: "Finished"
					}
				/>
				<StatTile
					label="Failed"
					value={count("failed")}
					className={cn(count("failed") > 0 && "border-red-500/30")}
				/>
			</div>

			<div className="flex max-h-80 flex-col gap-3 overflow-y-auto rounded-lg border p-3">
				{groups.map(([project, rows]) => (
					<div key={project} className="flex flex-col gap-1">
						<span className="text-[13px] font-medium text-muted-foreground">
							{project}
						</span>
						{rows.map((item) => (
							<div
								key={keyOf(item.serviceType, item.serviceId)}
								className="flex flex-col gap-0.5 py-1.5"
							>
								<div className="flex items-center gap-2">
									{STATUS[item.status].icon}
									<span className="truncate text-sm">{item.name}</span>
									<Badge variant="outline" className="text-xs">
										{TYPE_LABEL[item.serviceType]}
									</Badge>
									<span className="ml-auto text-xs text-muted-foreground">
										{STATUS[item.status].label}
									</span>
								</div>
								{item.status === "failed" && item.message && (
									<p className="pl-6 font-mono text-xs break-words text-red-600 dark:text-red-400">
										{item.message}
									</p>
								)}
							</div>
						))}
					</div>
				))}
			</div>

			{!active && run.status === "interrupted" && (
				<AlertBlock type="warning">
					Dokploy restarted during the move. Services marked Waiting stayed
					where they were; start another move to finish.
				</AlertBlock>
			)}
			{active && (
				<p className="text-[13px] text-muted-foreground">
					You can close this window. The move keeps running and shows here when
					you come back.
				</p>
			)}

			<DialogFooter>
				{!active && (
					<Button variant="outline" onClick={onAgain}>
						Start another move
					</Button>
				)}
				<Button onClick={onClose}>{active ? "Hide" : "Done"}</Button>
			</DialogFooter>
		</div>
	);
};
