import { Link } from "@tanstack/react-router";
import {
	Box,
	Boxes,
	ChevronRight,
	CircleAlert,
	CircleCheck,
	Container,
	FolderTree,
	Package,
	RefreshCw,
} from "lucide-react";
import { useEffect, useState } from "react";
import {
	HostDnsStatusRow,
	useHostDnsStatus,
} from "~/components/abhash/dns/host-dns-status";
import { AlertBlock } from "~/components/shared/alert-block";
import { EmptyState } from "~/components/shared/layout";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "~/components/ui/collapsible";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Skeleton } from "~/components/ui/skeleton";
import { Textarea } from "~/components/ui/textarea";
import { bundledIcons } from "~/lib/bundled-icons";
import { cn } from "~/lib/utils";
import type { RouterInputs, RouterOutputs } from "~/utils/api";

export type RepoScan = RouterOutputs["githubHub"]["scan"];
export type Unit = RepoScan["units"][number];
type ServiceInput = RouterInputs["githubHub"]["deployMany"]["services"][number];
export type DeployManyResult = RouterOutputs["githubHub"]["deployMany"];

export type DnsRequest = false | { proxied?: boolean; overwrite?: boolean };

export type UnitDraft = {
	selected: boolean;
	name: string;
	port: string;
	host: string;
	https: boolean;
	env: string;
	buildPath: string;
	dockerfile: string;
	dockerContextPath: string;
	buildCommand: string;
	startCommand: string;
	watchPaths: string;
	dns: DnsRequest;
	composeHosts: Record<string, { host: string; dns: DnsRequest }>;
};

export function FrameworkIcon({
	slug,
	className,
}: {
	slug: string | null;
	className?: string;
}) {
	const icon = slug ? bundledIcons.find((i) => i.slug === slug) : undefined;
	if (!icon) return null;
	return (
		<svg
			viewBox="0 0 24 24"
			className={cn("size-4 shrink-0 fill-current", className)}
			aria-hidden="true"
		>
			<path d={icon.path} />
		</svg>
	);
}

/** One repository is "simple" when it holds a single service at its root. */
export const isMultiUnit = (scan: RepoScan | undefined) =>
	!!scan &&
	(scan.units.length > 1 ||
		(scan.units.length === 1 && scan.units[0]?.path !== ""));

export const initialDrafts = (scan: RepoScan): Record<string, UnitDraft> =>
	Object.fromEntries(
		scan.units.map((unit) => {
			const lines = unit.compose
				? unit.compose.env.map((v) => `${v.key}=${v.value}`)
				: unit.envKeys.map((key) => `${key}=`);
			for (const hint of scan.hints.filter((h) => h.unitId === unit.id)) {
				const at = lines.indexOf(`${hint.key}=`);
				const line = `${hint.key}=${hint.value}`;
				if (at === -1) lines.push(line);
				else lines[at] = line;
			}
			const build = unit.build;
			return [
				unit.id,
				{
					selected: unit.selected,
					name: unit.name,
					port: unit.port ? String(unit.port) : "",
					host: "",
					https: true,
					env: lines.join("\n"),
					buildPath: build?.buildPath ?? "/",
					dockerfile: build?.dockerfile ?? "",
					dockerContextPath: build?.dockerContextPath ?? "",
					buildCommand: build?.buildCommand ?? "",
					startCommand: build?.startCommand ?? "",
					watchPaths: (build?.watchPaths ?? []).join("\n"),
					dns: false,
					composeHosts: {},
				} satisfies UnitDraft,
			];
		}),
	);

const portOf = (draft: UnitDraft) => (draft.port ? Number(draft.port) : 3000);

export const draftProblem = (unit: Unit, draft: UnitDraft) => {
	if (!draft.name.trim()) return "Give it a name.";
	if (unit.kind === "compose" || !draft.host.trim()) return null;
	const port = portOf(draft);
	return Number.isInteger(port) && port >= 1 && port <= 65535
		? null
		: "The port must be between 1 and 65535.";
};

export const toServiceInput = (unit: Unit, draft: UnitDraft): ServiceInput => {
	const isCompose = unit.kind === "compose";
	const lines = (text: string) =>
		text
			.split("\n")
			.map((l) => l.trim())
			.filter(Boolean);
	return {
		ref: unit.name,
		name: draft.name.trim(),
		kind: isCompose ? "compose" : "application",
		buildType: unit.build?.buildType ?? "railpack",
		buildPath: draft.buildPath.trim() || "/",
		dockerfile: draft.dockerfile.trim() || null,
		dockerContextPath: draft.dockerContextPath.trim() || null,
		composePath: unit.build?.composePath ?? undefined,
		watchPaths: lines(draft.watchPaths),
		buildCommand: draft.buildCommand.trim() || null,
		startCommand: draft.startCommand.trim() || null,
		nxProject: unit.build?.nxProject ?? null,
		env: draft.env.trim() ? draft.env : undefined,
		composeDomains: isCompose
			? (unit.compose?.web ?? []).flatMap((web) => {
					const entry = draft.composeHosts[web.service];
					return entry?.host.trim()
						? [
								{
									serviceName: web.service,
									host: entry.host.trim(),
									port: web.port,
									https: draft.https,
									createDnsRecord: entry.dns,
								},
							]
						: [];
				})
			: [],
		domain:
			!isCompose && draft.host.trim()
				? {
						host: draft.host.trim(),
						port: portOf(draft),
						https: draft.https,
						createDnsRecord: draft.dns,
					}
				: undefined,
	};
};

const KIND = {
	compose: {
		icon: Boxes,
		label: "Compose",
		tint: "bg-sky-500/10 text-sky-600 dark:text-sky-400",
	},
	dockerfile: {
		icon: Container,
		label: "Dockerfile",
		tint: "bg-blue-500/10 text-blue-600 dark:text-blue-400",
	},
	railpack: {
		icon: Box,
		label: "Railpack",
		tint: "bg-violet-500/10 text-violet-600 dark:text-violet-400",
	},
	library: {
		icon: Package,
		label: "Library",
		tint: "bg-muted text-muted-foreground",
	},
} as const;

const WORKSPACE_LABEL = {
	pnpm: "pnpm workspace",
	npm: "npm workspaces",
	yarn: "Yarn workspaces",
	bun: "Bun workspaces",
} as const;

export function ScanSkeleton() {
	return (
		<div className="flex flex-col gap-4" aria-busy="true">
			<div className="grid grid-cols-3 gap-2">
				{[0, 1, 2].map((i) => (
					<div
						key={i}
						className="flex flex-col gap-2 rounded-xl border border-border/70 bg-card/40 px-4 py-3.5"
					>
						<Skeleton className="h-3 w-16" />
						<Skeleton className="h-6 w-8" />
					</div>
				))}
			</div>
			<Skeleton className="h-3 w-48" />
			{[0.8, 0.6, 0.7].map((w) => (
				<div
					key={w}
					className="flex items-center gap-3 rounded-xl border bg-card p-3"
				>
					<Skeleton className="size-4 rounded-sm" />
					<Skeleton className="size-9 rounded-lg" />
					<div className="flex flex-1 flex-col gap-2">
						<Skeleton className="h-3" style={{ width: `${w * 50}%` }} />
						<Skeleton className="h-2.5" style={{ width: `${w * 70}%` }} />
					</div>
					<Skeleton className="h-8 w-16" />
				</div>
			))}
		</div>
	);
}

export function ScanSummary({
	scan,
	refreshing,
	onRefresh,
}: {
	scan: RepoScan;
	refreshing: boolean;
	onRefresh: () => void;
}) {
	const count = (kind: Unit["kind"]) =>
		scan.units.filter((u) => u.kind === kind).length;
	const apps = count("railpack") + count("dockerfile");
	const tiles = [
		{ label: "Apps", value: apps },
		{ label: "Compose files", value: count("compose") },
		{ label: "Libraries", value: count("library") },
	];
	const ws = scan.workspace;
	return (
		<div className="flex flex-col gap-3">
			<div className="grid grid-cols-3 gap-2">
				{tiles.map((t) => (
					<div
						key={t.label}
						className="t-tile-enter flex min-w-0 flex-col gap-1 rounded-xl border border-border/70 bg-card/40 px-4 py-3"
					>
						<span className="truncate text-[13px] text-muted-foreground">
							{t.label}
						</span>
						<span className="font-semibold text-2xl tabular-nums leading-8 tracking-tight">
							{t.value}
						</span>
					</div>
				))}
			</div>
			<div className="flex items-center gap-2 text-muted-foreground text-xs">
				<FolderTree className="size-3.5 shrink-0" />
				<span className="min-w-0 flex-1 truncate">
					{ws
						? [
								WORKSPACE_LABEL[ws.packageManager],
								ws.turbo && "Turborepo",
								ws.nx && "Nx",
							]
								.filter(Boolean)
								.join(" · ")
						: "No workspace"}
					{` · read ${scan.fileCount.toLocaleString()} files`}
				</span>
				<Button
					variant="ghost"
					size="icon-sm"
					onClick={onRefresh}
					disabled={refreshing}
					aria-label="Read the repository again"
					title="Read the repository again"
				>
					<RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} />
				</Button>
			</div>
			{scan.truncated && (
				<AlertBlock type="warning">
					This repository is too big to read in one go. Folders past the first
					25, or very large ones, may be missing from the list.
				</AlertBlock>
			)}
		</div>
	);
}

export function UnitList({
	scan,
	drafts,
	onChange,
	serverId,
}: {
	scan: RepoScan;
	drafts: Record<string, UnitDraft>;
	onChange: (id: string, patch: Partial<UnitDraft>) => void;
	serverId: string | null;
}) {
	if (scan.units.length === 0)
		return (
			<EmptyState
				icon={FolderTree}
				title="Nothing to run here yet"
				description="No Dockerfile, Compose file or app manifest within four folders of the root."
				hints={[
					"Add a Dockerfile or a package.json with a start script.",
					"Push it, then read the repository again.",
				]}
			/>
		);
	return (
		<div className="flex flex-col gap-2">
			<h3 className="font-medium text-sm">Found in this repository</h3>
			<ul className="flex flex-col gap-2">
				{scan.units.map((unit) => {
					const draft = drafts[unit.id];
					if (!draft) return null;
					return (
						<UnitRow
							key={unit.id}
							unit={unit}
							draft={draft}
							hint={scan.hints.find((h) => h.unitId === unit.id) ?? null}
							serverId={serverId}
							onChange={(patch) => onChange(unit.id, patch)}
						/>
					);
				})}
			</ul>
		</div>
	);
}

function UnitRow({
	unit,
	draft,
	hint,
	serverId,
	onChange,
}: {
	unit: Unit;
	draft: UnitDraft;
	hint: RepoScan["hints"][number] | null;
	serverId: string | null;
	onChange: (patch: Partial<UnitDraft>) => void;
}) {
	const [open, setOpen] = useState(false);
	const library = unit.kind === "library";
	const compose = unit.kind === "compose";
	const kind = KIND[unit.kind];
	const KindIcon = kind.icon;
	const dns = useHostDnsStatus({
		host: draft.host,
		enabled: draft.selected && !compose && !library,
		serverId,
	});
	const request = JSON.stringify(dns.request);
	useEffect(() => {
		onChange({ dns: dns.request });
	}, [request]);

	const folder = unit.path || "/";
	const detail = compose
		? `Compose: ${unit.composeServices ?? "?"} ${unit.composeServices === 1 ? "service" : "services"}`
		: unit.framework
			? `${unit.framework.name} · ${kind.label}`
			: kind.label;

	return (
		<li
			className={cn(
				"t-tile-enter rounded-xl border bg-card transition-colors duration-100",
				draft.selected ? "border-border" : "border-border/60",
				library && "opacity-60",
			)}
		>
			<div className="flex items-start gap-3 p-3">
				<Checkbox
					className="mt-2.5"
					checked={draft.selected}
					disabled={library}
					onCheckedChange={(v) => onChange({ selected: v === true })}
					aria-label={`Deploy ${draft.name}`}
				/>
				<span
					className={cn(
						"flex size-9 shrink-0 items-center justify-center rounded-lg",
						kind.tint,
					)}
				>
					{unit.framework?.icon && !compose ? (
						<FrameworkIcon slug={unit.framework.icon} />
					) : (
						<KindIcon className="size-4" />
					)}
				</span>
				<div className="flex min-w-0 flex-1 flex-col gap-1">
					<div className="flex items-center gap-2">
						{library ? (
							<span className="truncate font-medium text-sm">{unit.name}</span>
						) : (
							<Input
								value={draft.name}
								onChange={(e) => onChange({ name: e.target.value })}
								aria-label="Service name"
								className="h-8 min-w-0 flex-1 font-medium"
								disabled={!draft.selected}
							/>
						)}
						{!library && !compose && (
							<Input
								aria-label="Container port"
								inputMode="numeric"
								value={draft.port}
								placeholder="3000"
								className="h-8 w-20"
								disabled={!draft.selected}
								onChange={(e) =>
									onChange({ port: e.target.value.replace(/\D/g, "") })
								}
							/>
						)}
					</div>
					<div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-xs">
						<code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
							{folder}
						</code>
						<span>{detail}</span>
					</div>
					{unit.note && (
						<p className="text-muted-foreground text-xs">{unit.note}</p>
					)}
				</div>
			</div>
			{draft.selected && !library && (
				<div className="flex flex-col gap-3 border-t px-3 py-3 sm:pl-[4.25rem]">
					{compose && (unit.compose?.web.length ?? 0) > 0 && (
						<div className="flex flex-col gap-2">
							<p className="text-muted-foreground text-xs">
								Domains for the services that serve web pages. Databases and
								workers get none.
							</p>
							{unit.compose?.web.map((web) => (
								<ComposeDomainRow
									key={web.service}
									service={web.service}
									port={web.port}
									serverId={serverId}
									value={draft.composeHosts[web.service]?.host ?? ""}
									onChange={(host, dns) =>
										onChange({
											composeHosts: {
												...draft.composeHosts,
												[web.service]: { host, dns },
											},
										})
									}
								/>
							))}
							{Object.values(draft.composeHosts).some((h) => h.host.trim()) && (
								<Label className="flex items-center gap-2 font-normal">
									<Checkbox
										checked={draft.https}
										onCheckedChange={(v) => onChange({ https: v === true })}
									/>
									HTTPS with a Let's Encrypt certificate
								</Label>
							)}
						</div>
					)}
					{compose && (unit.compose?.warnings.length ?? 0) > 0 && (
						<ul className="flex flex-col gap-1 rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
							{unit.compose?.warnings.map((w) => (
								<li key={w}>{w}</li>
							))}
						</ul>
					)}
					{!compose && (
						<div className="flex flex-col gap-2">
							<Input
								value={draft.host}
								placeholder={`${draft.name || "app"}.example.com`}
								aria-label={`Domain for ${draft.name}`}
								onChange={(e) => onChange({ host: e.target.value })}
							/>
							<HostDnsStatusRow
								status={dns.status}
								checking={dns.checking}
								choice={dns.choice}
								onChoiceChange={dns.setChoice}
							/>
							{draft.host.trim() && (
								<Label className="flex items-center gap-2 font-normal">
									<Checkbox
										checked={draft.https}
										onCheckedChange={(v) => onChange({ https: v === true })}
									/>
									HTTPS with a Let's Encrypt certificate
								</Label>
							)}
						</div>
					)}
					<Collapsible open={open} onOpenChange={setOpen}>
						<CollapsibleTrigger asChild>
							<button
								type="button"
								className="inline-flex items-center gap-1 text-muted-foreground text-xs transition-colors duration-100 hover:text-foreground"
							>
								<ChevronRight
									className={cn(
										"size-3.5 transition-transform duration-150",
										open && "rotate-90",
									)}
								/>
								Build and variables
							</button>
						</CollapsibleTrigger>
						<CollapsibleContent className="mt-3 flex flex-col gap-3">
							<p className="text-muted-foreground text-xs">{unit.reason}</p>
							<BuildFields unit={unit} draft={draft} onChange={onChange} />
							<div className="flex flex-col gap-1.5">
								<Label className="text-xs">Environment variables</Label>
								<Textarea
									value={draft.env}
									rows={4}
									spellCheck={false}
									placeholder={"DATABASE_URL=\nSECRET_KEY="}
									className="font-mono text-xs"
									onChange={(e) => onChange({ env: e.target.value })}
								/>
								{hint && (
									<p className="text-muted-foreground text-xs">
										{`{{${hint.ref}}}`} becomes {hint.ref}'s internal name once
										it's created. {hint.reason}
									</p>
								)}
							</div>
						</CollapsibleContent>
					</Collapsible>
				</div>
			)}
		</li>
	);
}

function BuildFields({
	unit,
	draft,
	onChange,
}: {
	unit: Unit;
	draft: UnitDraft;
	onChange: (patch: Partial<UnitDraft>) => void;
}) {
	const build = unit.build;
	if (!build) return null;
	const text = (label: string, key: keyof UnitDraft, placeholder?: string) => (
		<div className="flex flex-col gap-1.5">
			<Label className="text-xs">{label}</Label>
			<Input
				value={String(draft[key])}
				placeholder={placeholder}
				className="h-8 font-mono text-xs"
				onChange={(e) => onChange({ [key]: e.target.value })}
			/>
		</div>
	);
	return (
		<div className="flex flex-col gap-3">
			{unit.kind === "compose" ? (
				<div className="flex flex-col gap-1.5">
					<Label className="text-xs">Compose file</Label>
					<code className="rounded-md bg-muted px-2 py-1.5 font-mono text-xs">
						{build.composePath}
					</code>
				</div>
			) : build.buildType === "dockerfile" ? (
				<div className="grid gap-3 sm:grid-cols-2">
					{text("Dockerfile", "dockerfile", "Dockerfile")}
					{text("Build context", "dockerContextPath", "Next to the Dockerfile")}
				</div>
			) : (
				<>
					{text("Build path", "buildPath", "/")}
					{build.nxProject && (
						<p className="text-muted-foreground text-xs">
							Railpack builds and starts the Nx project {build.nxProject}. Fill
							in the commands below only to override it.
						</p>
					)}
					{text("Build command", "buildCommand", "Railpack's default")}
					{text("Start command", "startCommand", "Railpack's default")}
				</>
			)}
			<div className="flex flex-col gap-1.5">
				<Label className="text-xs">Watch paths</Label>
				<Textarea
					value={draft.watchPaths}
					rows={Math.min(Math.max(draft.watchPaths.split("\n").length, 2), 5)}
					spellCheck={false}
					placeholder="Empty redeploys on every push"
					className="font-mono text-xs"
					onChange={(e) => onChange({ watchPaths: e.target.value })}
				/>
				<p className="text-muted-foreground text-xs">
					A push redeploys this service only when it changes files matching one
					of these, one per line.
				</p>
			</div>
		</div>
	);
}

export function DeployResults({ result }: { result: DeployManyResult }) {
	return (
		<ul className="divide-y overflow-hidden rounded-xl border bg-card">
			{result.services.map((s) => {
				const ok = s.created && !s.error;
				return (
					<li key={s.ref} className="t-tile-enter flex items-start gap-3 p-3">
						{ok ? (
							<CircleCheck className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
						) : (
							<CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" />
						)}
						<div className="min-w-0 flex-1">
							{s.id && result.projectId ? (
								<Link
									{...(s.type === "compose"
										? {
												to: "/dashboard/project/$projectId/environment/$environmentId/services/compose/$composeId" as const,
												params: {
													projectId: result.projectId,
													environmentId: result.environmentId,
													composeId: s.id,
												},
											}
										: {
												to: "/dashboard/project/$projectId/environment/$environmentId/services/application/$applicationId" as const,
												params: {
													projectId: result.projectId,
													environmentId: result.environmentId,
													applicationId: s.id,
												},
											})}
									search={
										{ tab: s.deployed ? "deployments" : "general" } as never
									}
									className="font-medium text-sm hover:underline"
								>
									{s.name}
								</Link>
							) : (
								<span className="font-medium text-sm">{s.name}</span>
							)}
							<p className="text-muted-foreground text-xs">
								{s.error
									? s.error
									: s.deployed
										? "Created and queued to deploy."
										: "Created. Deploy it when you're ready."}
							</p>
						</div>
					</li>
				);
			})}
		</ul>
	);
}

function ComposeDomainRow({
	service,
	port,
	serverId,
	value,
	onChange,
}: {
	service: string;
	port: number;
	serverId: string | null;
	value: string;
	onChange: (host: string, dns: DnsRequest) => void;
}) {
	const dns = useHostDnsStatus({ host: value, enabled: true, serverId });
	const request = JSON.stringify(dns.request);
	useEffect(() => {
		onChange(value, dns.request);
	}, [request]);
	return (
		<div className="flex flex-col gap-1.5 rounded-md border px-3 py-2">
			<div className="flex items-center justify-between gap-2 text-xs">
				<span className="font-medium">{service}</span>
				<span className="text-muted-foreground font-mono">port {port}</span>
			</div>
			<Input
				value={value}
				placeholder={`${service}.example.com`}
				aria-label={`Domain for ${service}`}
				onChange={(e) => onChange(e.target.value, dns.request)}
			/>
			<HostDnsStatusRow
				status={dns.status}
				checking={dns.checking}
				choice={dns.choice}
				onChoiceChange={dns.setChoice}
			/>
		</div>
	);
}
