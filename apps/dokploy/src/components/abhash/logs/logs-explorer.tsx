import { formatDistanceToNow } from "date-fns";
import { FileSearch, Search, ServerIcon } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { toast } from "sonner";
import { EmptyState, Section } from "~/components/shared/layout";
import { ListSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
import { Input } from "~/components/ui/input";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectLabel,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { cn } from "~/lib/utils";
import { api, type RouterOutputs } from "~/utils/api";
import { useDebounce } from "~/utils/hooks/use-debounce";

type Level = "debug" | "info" | "warn" | "error";
type Line = RouterOutputs["abhashLogs"]["server"]["lines"][number];
type Service = RouterOutputs["abhashLogs"]["services"][number];
type Recent = RouterOutputs["abhashLogs"]["recent"][number];

const LEVELS: { value: Level | "all"; label: string }[] = [
	{ value: "all", label: "All levels" },
	{ value: "info", label: "Info and above" },
	{ value: "warn", label: "Warnings and errors" },
	{ value: "error", label: "Errors only" },
];

const WINDOWS = [
	{ value: "1h", label: "Last hour", ms: 60 * 60_000 },
	{ value: "24h", label: "Last 24 hours", ms: 24 * 60 * 60_000 },
	{ value: "7d", label: "Last 7 days", ms: 7 * 24 * 60 * 60_000 },
	{ value: "30d", label: "Last 30 days", ms: 30 * 24 * 60 * 60_000 },
	{ value: "all", label: "Any time", ms: 0 },
] as const;
type Window = (typeof WINDOWS)[number]["value"];

const RETENTION = [3, 7, 14, 30, 90];

const KIND_LABEL: Record<Service["kind"], string> = {
	application: "app",
	compose: "compose",
	postgres: "postgres",
	mysql: "mysql",
	mariadb: "mariadb",
	mongo: "mongo",
	redis: "redis",
};

const LEVEL_TONE: Record<Level, string> = {
	debug: "text-muted-foreground",
	info: "text-muted-foreground",
	warn: "text-amber-500",
	error: "text-red-500",
};

const Highlight = ({ text, needle }: { text: string; needle: string }) => {
	if (!needle) return <>{text}</>;
	const lower = text.toLowerCase();
	const parts: ReactNode[] = [];
	let from = 0;
	let at = lower.indexOf(needle, from);
	while (at !== -1) {
		parts.push(text.slice(from, at));
		parts.push(
			<mark key={at} className="rounded-sm bg-amber-400/30 text-foreground">
				{text.slice(at, at + needle.length)}
			</mark>,
		);
		from = at + needle.length;
		at = lower.indexOf(needle, from);
	}
	parts.push(text.slice(from));
	return <>{parts}</>;
};

const formatTime = (iso: string | null) => {
	if (!iso) return "";
	const date = new Date(iso);
	return date.toLocaleString(undefined, {
		month: "short",
		day: "numeric",
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
	});
};

const LogLines = ({
	lines,
	needle,
	showSource,
}: {
	lines: Line[];
	needle: string;
	showSource?: boolean;
}) => (
	<div className="overflow-x-auto rounded-lg border bg-muted/30">
		<ol className="min-w-0 py-1 font-mono text-xs leading-5">
			{lines.map((line, index) => (
				<li
					// biome-ignore lint/suspicious/noArrayIndexKey: log lines repeat and have no id
					key={index}
					className="flex gap-3 px-3 hover:bg-muted/60"
				>
					{line.time && (
						<time
							dateTime={line.time}
							className="shrink-0 text-muted-foreground tabular-nums"
						>
							{formatTime(line.time)}
						</time>
					)}
					<span
						className={cn("w-10 shrink-0 uppercase", LEVEL_TONE[line.level])}
					>
						{line.level}
					</span>
					{showSource && line.source && (
						<span className="max-w-40 shrink-0 truncate text-muted-foreground">
							{line.source}
						</span>
					)}
					<span className="min-w-0 whitespace-pre-wrap break-all">
						<Highlight text={line.message} needle={needle} />
					</span>
				</li>
			))}
		</ol>
	</div>
);

const useFilters = (initialWindow: Window = "24h") => {
	const [text, setText] = useState("");
	const [level, setLevel] = useState<Level | "all">("all");
	const [window, setWindow] = useState<Window>(initialWindow);
	const debounced = useDebounce(text.trim(), 400);
	// Rounded to the minute so the query key holds still between renders.
	const since = useMemo(() => {
		const span = WINDOWS.find((entry) => entry.value === window)?.ms ?? 0;
		if (!span) return undefined;
		const now = Math.floor(Date.now() / 60_000) * 60_000;
		return new Date(now - span).toISOString();
	}, [window]);
	return {
		text,
		setText,
		level,
		setLevel,
		window,
		setWindow,
		query: {
			text: debounced || undefined,
			level: level === "all" ? undefined : level,
			since,
		},
		needle: debounced.toLowerCase(),
	};
};

type Filters = ReturnType<typeof useFilters>;

const FilterBar = ({
	filters,
	children,
}: {
	filters: Filters;
	children?: ReactNode;
}) => (
	<div className="flex flex-wrap items-center gap-2">
		{children}
		<div className="relative w-full sm:w-auto sm:min-w-56 sm:flex-1">
			<Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
			<Input
				value={filters.text}
				placeholder="Search text"
				aria-label="Search log text"
				className="pl-8"
				onChange={(event) => filters.setText(event.target.value)}
			/>
		</div>
		<Select
			value={filters.level}
			onValueChange={(value) => filters.setLevel(value as Level | "all")}
		>
			<SelectTrigger
				className="w-[calc(50%-0.25rem)] sm:w-44"
				aria-label="Level"
			>
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				{LEVELS.map((entry) => (
					<SelectItem key={entry.value} value={entry.value}>
						{entry.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
		<Select
			value={filters.window}
			onValueChange={(value) => filters.setWindow(value as Window)}
		>
			<SelectTrigger
				className="w-[calc(50%-0.25rem)] sm:w-40"
				aria-label="Time range"
			>
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				{WINDOWS.map((entry) => (
					<SelectItem key={entry.value} value={entry.value}>
						{entry.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	</div>
);

const ServicePicker = ({
	services,
	value,
	onChange,
}: {
	services: Service[];
	value: string;
	onChange: (value: string) => void;
}) => {
	const byProject = useMemo(() => {
		const groups = new Map<string, Service[]>();
		for (const service of services) {
			const key = service.project;
			groups.set(key, [...(groups.get(key) ?? []), service]);
		}
		return [...groups.entries()];
	}, [services]);
	return (
		<Select value={value} onValueChange={onChange}>
			<SelectTrigger className="w-full sm:w-64" aria-label="Service">
				<SelectValue placeholder="Pick a service" />
			</SelectTrigger>
			<SelectContent>
				{byProject.map(([project, entries]) => (
					<SelectGroup key={project}>
						<SelectLabel>{project}</SelectLabel>
						{entries.map((service) => (
							<SelectItem key={service.id} value={service.id}>
								<span className="flex items-center gap-2">
									{service.name}
									<span className="text-xs text-muted-foreground">
										{KIND_LABEL[service.kind]} · {service.environment}
									</span>
								</span>
							</SelectItem>
						))}
					</SelectGroup>
				))}
			</SelectContent>
		</Select>
	);
};

const Matched = ({ shown, matched }: { shown: number; matched: number }) => (
	<p className="text-[13px] text-muted-foreground">
		{matched === shown
			? `${matched} ${matched === 1 ? "line" : "lines"}`
			: `Newest ${shown} of ${matched} matching lines`}
	</p>
);

const NoMatches = () => (
	<EmptyState
		icon={Search}
		title="No lines match"
		description="Try other words, a lower level or a longer time range."
	/>
);

const statusVariant = (status: string | null) => {
	if (status === "error") return "red";
	if (status === "done") return "green";
	return "outline";
};

const RecentDeployments = ({
	rows,
	onPick,
}: {
	rows: Recent[];
	onPick: (serviceId: string) => void;
}) => (
	<Section
		title="Latest deployments"
		description="Open one to read its output, or pick a service above."
	>
		<ul className="divide-y rounded-lg border">
			{rows.map((row) => (
				<li key={row.deploymentId}>
					<button
						type="button"
						onClick={() => onPick(row.serviceId)}
						className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-muted/60"
					>
						<span className="min-w-0 flex-1">
							<span className="block truncate text-sm font-medium">
								{row.service}
							</span>
							<span className="block truncate text-xs text-muted-foreground">
								{row.project} · {row.title}
							</span>
						</span>
						<span className="shrink-0 text-xs text-muted-foreground">
							{formatDistanceToNow(new Date(row.createdAt), {
								addSuffix: true,
							})}
						</span>
						<Badge variant={statusVariant(row.status)}>
							{row.status ?? "unknown"}
						</Badge>
					</button>
				</li>
			))}
		</ul>
	</Section>
);

const DeploymentLogs = ({ services }: { services: Service[] }) => {
	const filters = useFilters("30d");
	const recent = api.abhashLogs.recent.useQuery();
	const buildable = services.filter(
		(service) => service.kind === "application" || service.kind === "compose",
	);
	const [serviceId, setServiceId] = useState("");
	const service = buildable.find((entry) => entry.id === serviceId);
	const { data, isFetching, isPending } = api.abhashLogs.deployments.useQuery(
		{
			serviceId,
			kind: (service?.kind ?? "application") as "application" | "compose",
			...filters.query,
			limit: 200,
		},
		{ enabled: !!service, placeholderData: (previous) => previous },
	);
	return (
		<div className="flex flex-col gap-4">
			<FilterBar filters={filters}>
				<ServicePicker
					services={buildable}
					value={serviceId}
					onChange={setServiceId}
				/>
			</FilterBar>
			{!service && recent.isPending ? (
				<ListSkeleton rowHeight={48} columns={2} />
			) : !service && recent.data?.length ? (
				<RecentDeployments rows={recent.data} onPick={setServiceId} />
			) : !service ? (
				<EmptyState
					icon={FileSearch}
					title="Pick an application or compose service"
					description="Its last 25 deployments in the time range are searched, build output included."
				/>
			) : isPending ? (
				<ListSkeleton rowHeight={24} columns={1} />
			) : !data || data.groups.length === 0 ? (
				<NoMatches />
			) : (
				<div className={cn("flex flex-col gap-6", isFetching && "opacity-70")}>
					{data.groups.map((group) => (
						<Section
							key={group.deploymentId}
							title={group.title}
							description={`${formatDistanceToNow(new Date(group.createdAt), { addSuffix: true })} · ${group.matched} matching ${group.matched === 1 ? "line" : "lines"}`}
							actions={
								<Badge variant={statusVariant(group.status)}>
									{group.status ?? "unknown"}
								</Badge>
							}
						>
							<LogLines lines={group.lines} needle={filters.needle} />
						</Section>
					))}
				</div>
			)}
		</div>
	);
};

const ContainerLogs = ({ services }: { services: Service[] }) => {
	const filters = useFilters("all");
	const recent = api.abhashLogs.recent.useQuery();
	const [picked, setServiceId] = useState("");
	// Opens on the service deployed last, so the tab never starts empty.
	const serviceId = picked || (recent.data?.[0]?.serviceId ?? "");
	const service = services.find((entry) => entry.id === serviceId);
	const { data, isFetching, isPending } = api.abhashLogs.containers.useQuery(
		{
			serviceId,
			kind: service?.kind ?? "application",
			...filters.query,
			limit: 1000,
		},
		{ enabled: !!service, placeholderData: (previous) => previous },
	);
	return (
		<div className="flex flex-col gap-4">
			<FilterBar filters={filters}>
				<ServicePicker
					services={services}
					value={serviceId}
					onChange={setServiceId}
				/>
			</FilterBar>
			{!service && recent.isPending ? (
				<ListSkeleton rowHeight={24} columns={1} />
			) : !service ? (
				<EmptyState
					icon={FileSearch}
					title="Pick a service"
					description="Reads the last 5,000 lines of each of its containers, stopped ones included."
				/>
			) : isPending ? (
				<ListSkeleton rowHeight={24} columns={1} />
			) : !data || data.lines.length === 0 ? (
				<NoMatches />
			) : (
				<div className={cn("flex flex-col gap-2", isFetching && "opacity-70")}>
					<Matched shown={data.lines.length} matched={data.matched} />
					<LogLines lines={data.lines} needle={filters.needle} showSource />
				</div>
			)}
		</div>
	);
};

const ServerLog = () => {
	const utils = api.useUtils();
	const filters = useFilters();
	const { data, isFetching, isPending } = api.abhashLogs.server.useQuery(
		{ ...filters.query, limit: 1000 },
		{ placeholderData: (previous) => previous },
	);
	const setRetention = api.abhashLogs.setRetention.useMutation({
		onSuccess: async () => {
			toast.success("Saved");
			await utils.abhashLogs.server.invalidate();
		},
		onError: (error) => toast.error(error.message),
	});
	return (
		<div className="flex flex-col gap-4">
			<FilterBar filters={filters}>
				<Select
					value={String(data?.retentionDays ?? 14)}
					onValueChange={(value) =>
						setRetention.mutate({ retentionDays: Number(value) })
					}
				>
					<SelectTrigger
						className="w-full sm:w-44"
						aria-label="Keep the log for"
					>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{[...new Set([...RETENTION, data?.retentionDays ?? 14])]
							.sort((a, b) => a - b)
							.map((days) => (
								<SelectItem key={days} value={String(days)}>
									Keep {days} days
								</SelectItem>
							))}
					</SelectContent>
				</Select>
			</FilterBar>
			{isPending ? (
				<ListSkeleton rowHeight={24} columns={1} />
			) : !data?.available ? (
				<EmptyState
					icon={ServerIcon}
					title="Dokploy's log is not being written"
					description="Dokploy starts writing its own log when it starts. Restart it to begin."
				/>
			) : data.lines.length === 0 ? (
				<NoMatches />
			) : (
				<div className={cn("flex flex-col gap-2", isFetching && "opacity-70")}>
					<Matched shown={data.lines.length} matched={data.matched} />
					<LogLines lines={data.lines} needle={filters.needle} />
				</div>
			)}
		</div>
	);
};

export const LogsExplorer = ({
	tab,
	onTab,
}: {
	tab: "deployments" | "containers" | "dokploy";
	onTab: (tab: string) => void;
}) => {
	const { data: services = [], isPending } = api.abhashLogs.services.useQuery();
	const { data: user } = api.user.get.useQuery();
	const { data: isCloud } = api.settings.isCloud.useQuery();
	const isAdmin = user?.role === "owner" || user?.role === "admin";
	const active = tab === "dokploy" && !isAdmin ? "deployments" : tab;
	return (
		<Tabs value={active} onValueChange={onTab}>
			<TabsList>
				<TabsTrigger value="deployments">Builds and deploys</TabsTrigger>
				<TabsTrigger value="containers">Containers</TabsTrigger>
				{isAdmin && !isCloud && (
					<TabsTrigger value="dokploy">Dokploy</TabsTrigger>
				)}
			</TabsList>
			<TabsContent value="deployments">
				{isPending ? (
					<ListSkeleton rowHeight={24} columns={1} />
				) : (
					<DeploymentLogs services={services} />
				)}
			</TabsContent>
			<TabsContent value="containers">
				{isPending ? (
					<ListSkeleton rowHeight={24} columns={1} />
				) : (
					<ContainerLogs services={services} />
				)}
			</TabsContent>
			{isAdmin && !isCloud && (
				<TabsContent value="dokploy">
					<ServerLog />
				</TabsContent>
			)}
		</Tabs>
	);
};
