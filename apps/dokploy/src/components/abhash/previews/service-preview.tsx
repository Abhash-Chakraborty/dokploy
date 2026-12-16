import { Link } from "@tanstack/react-router";
import { Toggle, ToggleGroup } from "@ui-sdk/react/toggle";
import { format, formatDistanceToNow, isToday } from "date-fns";
import { CircuitBoard, GlobeIcon, ImageOff } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { storedState } from "~/components/shared/live-status";
import { useShowAfter } from "~/components/shared/skeletons";
import { Button } from "~/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "~/components/ui/card";
import { Skeleton } from "~/components/ui/skeleton";
import { usePermissions } from "~/hooks/use-permissions";
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";
import {
	diffPair,
	type PreviewRow,
	previewName,
	previewSrc,
	takenAgo,
	takenOn,
	takenOnAmong,
} from "./format";
import { PreviewCompare } from "./preview-compare";
import { PreviewAddress } from "./preview-thumb";

type Props = {
	serviceId: string;
	type: "application" | "compose";
	name?: string;
	icon?: string | null;
	status?: string | null;
};

// A preview starts once the deploy finishes and waits for the site to answer.
const PREVIEW_WINDOW_MS = 3 * 60 * 1000;
const POLL_MS = 5000;

const toneDot = {
	running: "bg-status-running",
	deploying: "bg-status-deploying animate-pulse motion-reduce:animate-none",
	restarting: "bg-status-restarting",
	failed: "bg-status-failed",
	stopped: "bg-status-stopped",
} as const;

export function ServicePreview({ serviceId, type, name, icon, status }: Props) {
	const utils = api.useUtils();
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [comparing, setComparing] = useState(false);

	const { data: permissions } = usePermissions();
	const { data: settings } = api.previews.settings.useQuery({ serviceId });
	const { data: deployments } = api.deployment.allByType.useQuery(
		{ id: serviceId, type },
		{
			refetchInterval: (query) =>
				query.state.data?.[0]?.status === "running" ? POLL_MS : false,
		},
	);
	const latestDeploy = deployments?.[0];
	const off = settings?.enabled === false;

	const { data: all, isPending } = api.previews.forService.useQuery(
		{ serviceId, type },
		{
			refetchInterval: (query) => {
				const data = query.state.data;
				if (data?.some((row) => row.status === "pending")) return POLL_MS;
				const awaitingRow =
					!off &&
					latestDeploy?.status === "done" &&
					finishedRecently(latestDeploy) &&
					!data?.some((row) => row.deploymentId === latestDeploy.deploymentId);
				return awaitingRow ? POLL_MS : false;
			},
		},
	);

	// The service status flips before this list hears of a new deploy; reload it
	// then, so the last deploy and the wait for its preview stay current.
	const lastStatus = useRef(status);
	useEffect(() => {
		if (lastStatus.current === status) return;
		lastStatus.current = status;
		void utils.deployment.allByType.invalidate({ id: serviceId, type });
	}, [status, serviceId, type, utils]);

	if (isPending) return <PreviewSkeleton />;

	const rows = (all ?? []).filter((row) => !row.previewDeploymentId);
	const done = rows.filter((row) => row.status === "done");
	const selected =
		rows.find((row) => row.deploymentId === selectedId) ?? rows[0];
	const addressRow = selected?.url ? selected : rows.find((row) => row.url);
	const canEdit = !!permissions?.service.create;
	const showCompare = comparing && done.length > 1;
	const deploying = status === "running" || latestDeploy?.status === "running";
	const awaitingPreview =
		!off &&
		latestDeploy?.status === "done" &&
		finishedRecently(latestDeploy) &&
		!rows.some((row) => row.deploymentId === latestDeploy.deploymentId);

	const showsStills =
		selected &&
		(selected.status === "done" ||
			(selected.status === "pending" && !!selected.capturedAt));

	let reason: ReactNode = "A preview appears after the next deploy";
	let waiting = false;
	if (selected?.status === "pending" || (!selected && awaitingPreview)) {
		reason = "Taking a preview…";
		waiting = true;
	} else if (selected?.status === "failed") {
		reason = `Preview failed · ${selected.error ?? "no reason was recorded"}`;
	} else if (selected?.status === "skipped") {
		reason = selected.error ?? "No preview was taken for this deploy";
	} else if (off) {
		reason = <OffNote canEdit={canEdit} />;
	} else if (deploying) {
		reason = "A preview appears when this deploy finishes";
	} else if (deployments && deployments.length === 0) {
		reason = "A preview appears after the first deploy";
	}

	const state = status === undefined ? null : storedState(status);
	const lastDeployAt = latestDeploy
		? new Date(latestDeploy.finishedAt ?? latestDeploy.createdAt)
		: null;
	// Nothing has been captured and nothing is on its way, so a 16:10 frame
	// would only hold an icon and a sentence.
	const compact = !showsStills && !waiting && rows.length === 0;
	const olderThanLatest =
		selected?.status === "done" &&
		!!latestDeploy &&
		selected.deploymentId !== latestDeploy.deploymentId;

	return (
		<Card span={8}>
			<CardHeader>
				<CardTitle>Preview</CardTitle>
			</CardHeader>
			<CardContent className="@container">
				{showCompare ? (
					<PreviewCompare
						key={selected?.deploymentId}
						rows={done}
						initialAfter={
							selected?.status === "done" ? selected.deploymentId : undefined
						}
						onClose={() => setComparing(false)}
					/>
				) : (
					<div
						className={cn(
							"grid gap-x-6 gap-y-4",
							compact
								? "items-center @2xl:grid-cols-2"
								: "@2xl:grid-cols-[minmax(0,min(40%,520px))_minmax(0,1fr)]",
						)}
					>
						{showsStills ? (
							<Stills
								row={selected}
								retaking={
									selected.status === "pending" ||
									(awaitingPreview && selected === rows[0])
								}
							/>
						) : compact ? (
							<CompactPlaceholder
								type={type}
								name={name}
								icon={icon}
								reason={reason}
							/>
						) : (
							<Placeholder
								type={type}
								name={name}
								icon={icon}
								reason={reason}
								waiting={waiting}
							/>
						)}
						<div className="flex min-w-0 flex-col gap-4">
							<dl className="grid grid-cols-2 content-start gap-x-6 gap-y-3 text-[13px] leading-5 @4xl:grid-cols-3">
								{selected?.status === "done" && selected.title && (
									<Detail label="Page">{selected.title}</Detail>
								)}
								{selected?.status === "done" && selected.error && (
									<Detail label="Note">
										<span title="Previews load the page signed out, so they show what a visitor sees first.">
											{selected.error}
										</span>
									</Detail>
								)}
								{addressRow && (
									<Detail label="Address">
										<PreviewAddress row={addressRow} />
									</Detail>
								)}
								{state && (
									<Detail label="Status">
										<span className="inline-flex items-center gap-2">
											<span
												aria-hidden
												className={cn(
													"size-1.5 shrink-0 rounded-full",
													toneDot[state.tone],
												)}
											/>
											{state.label}
										</span>
									</Detail>
								)}
								{deployments && (
									<Detail label="Last deploy">
										{lastDeployAt ? (
											<time
												dateTime={lastDeployAt.toISOString()}
												title={format(lastDeployAt, "MMM d, yyyy HH:mm")}
											>
												{formatDistanceToNow(lastDeployAt, { addSuffix: true })}
											</time>
										) : (
											<span className="text-muted-foreground">Not yet</span>
										)}
									</Detail>
								)}
								{olderThanLatest && (
									<Detail label="Showing">
										Preview from {takenOn(selected)}
										<span className="text-muted-foreground">
											{" "}
											· {takenAgo(selected)}
										</span>
									</Detail>
								)}
								{selected?.status === "done" && (
									<Detail label="Change">{diffPair(selected)}</Detail>
								)}
								{selected?.status === "done" &&
									!!selected.httpStatus &&
									selected.httpStatus >= 400 && (
										<Detail label="Response">
											<span className="tabular-nums">
												HTTP {selected.httpStatus}
											</span>
										</Detail>
									)}
								{off && rows.length > 0 && (
									<Detail label="Previews">
										<OffNote canEdit={canEdit} />
									</Detail>
								)}
							</dl>
							{rows.length > 1 && selected && (
								<History
									rows={rows}
									selectedId={selected.deploymentId}
									onSelect={setSelectedId}
									onCompare={
										done.length > 1 ? () => setComparing(true) : undefined
									}
								/>
							)}
						</div>
					</div>
				)}
			</CardContent>
		</Card>
	);
}

const shortTaken = (row: PreviewRow) => {
	const at = new Date(row.capturedAt ?? row.createdAt);
	return format(at, isToday(at) ? "HH:mm" : "MMM d");
};

const finishedRecently = (deployment: {
	finishedAt?: string | null;
	createdAt: string;
}) =>
	Date.now() -
		new Date(deployment.finishedAt ?? deployment.createdAt).getTime() <
	PREVIEW_WINDOW_MS;

function Detail({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className="flex min-w-0 flex-col gap-0.5">
			<dt className="text-xs text-muted-foreground">{label}</dt>
			<dd className="min-w-0 truncate">{children}</dd>
		</div>
	);
}

function OffNote({ canEdit }: { canEdit: boolean }) {
	return (
		<>
			Previews are off
			{canEdit && (
				<>
					{" · "}
					<Link
						to="."
						search={{ tab: "advanced" }}
						hash="preview-settings"
						className="underline underline-offset-2 outline-none hover:text-foreground focus-visible:text-foreground"
					>
						turn on in Advanced
					</Link>
				</>
			)}
		</>
	);
}

function ServiceGlyph({
	type,
	icon,
}: {
	type: Props["type"];
	icon?: string | null;
}) {
	if (icon) return <img src={icon} alt="" className="size-6 object-contain" />;
	return type === "compose" ? (
		<CircuitBoard className="size-5 text-muted-foreground" aria-hidden />
	) : (
		<GlobeIcon className="size-5 text-muted-foreground" aria-hidden />
	);
}

function CompactPlaceholder({
	type,
	name,
	icon,
	reason,
}: {
	type: Props["type"];
	name?: string;
	icon?: string | null;
	reason: ReactNode;
}) {
	return (
		<div className="flex min-w-0 items-center gap-3 rounded-lg border border-dashed border-border/70 px-4 py-3">
			<span className="grid size-10 shrink-0 place-items-center rounded-lg border border-border/70 bg-background">
				<ServiceGlyph type={type} icon={icon} />
			</span>
			<div className="flex min-w-0 flex-col gap-0.5">
				{name && <span className="truncate text-sm font-medium">{name}</span>}
				<span className="line-clamp-2 text-[13px] text-muted-foreground">
					{reason}
				</span>
			</div>
		</div>
	);
}

function PreviewSkeleton() {
	const show = useShowAfter();
	return (
		<Card span={8}>
			<CardHeader>
				<CardTitle>Preview</CardTitle>
			</CardHeader>
			<CardContent className="@container">
				{show ? (
					<div
						role="status"
						aria-label="Loading preview"
						className="grid gap-x-6 gap-y-4 @2xl:grid-cols-[minmax(0,min(40%,520px))_minmax(0,1fr)]"
					>
						<Skeleton className="aspect-[16/10] w-full rounded-lg" />
						<div className="grid grid-cols-2 content-start gap-x-6 gap-y-3 @4xl:grid-cols-3">
							{Array.from({ length: 3 }, (_, item) => (
								<div key={item} className="flex flex-col gap-1.5">
									<Skeleton className="h-3 w-14" />
									<Skeleton className="h-4 w-24" />
								</div>
							))}
						</div>
					</div>
				) : (
					<div aria-busy className="min-h-24" />
				)}
			</CardContent>
		</Card>
	);
}

const frame =
	"relative aspect-[16/10] w-full overflow-hidden rounded-lg border border-border/70 bg-muted";

function Placeholder({
	type,
	name,
	icon,
	reason,
	waiting,
}: {
	type: Props["type"];
	name?: string;
	icon?: string | null;
	reason: ReactNode;
	waiting: boolean;
}) {
	return (
		<div className={cn(frame, "grid place-items-center bg-muted/40 p-4")}>
			{waiting && (
				<span
					aria-hidden
					className="absolute inset-0 animate-pulse bg-muted motion-reduce:animate-none"
				/>
			)}
			<div className="relative flex max-w-[85%] min-w-0 flex-col items-center gap-2 text-center">
				<span className="grid size-10 place-items-center rounded-lg border border-border/70 bg-background">
					<ServiceGlyph type={type} icon={icon} />
				</span>
				{name && (
					<span className="max-w-full truncate text-sm font-medium">
						{name}
					</span>
				)}
				<span
					role={waiting ? "status" : undefined}
					className="line-clamp-2 text-[13px] text-muted-foreground"
				>
					{reason}
				</span>
			</div>
		</div>
	);
}

function Stills({ row, retaking }: { row: PreviewRow; retaking: boolean }) {
	const subject = previewName(row);
	return (
		<div className={frame}>
			<a
				href={previewSrc(row, "desktop.webp")}
				target="_blank"
				rel="noreferrer"
				className="block size-full outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset"
			>
				<img
					src={previewSrc(row, "desktop.webp")}
					srcSet={`${previewSrc(row, "desktop-thumb.webp")} 480w, ${previewSrc(row, "desktop.webp")} 1440w`}
					sizes="(min-width: 1024px) 520px, 100vw"
					alt={`Desktop preview of ${subject}, opens full size`}
					width={520}
					height={325}
					decoding="async"
					className="size-full object-cover object-top"
				/>
			</a>
			<a
				href={previewSrc(row, "mobile.webp")}
				target="_blank"
				rel="noreferrer"
				className="absolute right-2.5 bottom-2.5 block aspect-[390/844] w-[17%] min-w-12 overflow-hidden rounded-md border border-border/70 bg-muted shadow-md ring-2 ring-background outline-none focus-visible:ring-ring/60"
			>
				<img
					src={previewSrc(row, "mobile-thumb.webp")}
					alt={`Phone preview of ${subject}, opens full size`}
					width={88}
					height={190}
					decoding="async"
					className="size-full object-cover object-top"
				/>
			</a>
			{retaking && (
				<span
					role="status"
					className="absolute bottom-2.5 left-2.5 inline-flex items-center gap-1.5 rounded-full bg-background/90 px-2 py-0.5 text-xs font-medium"
				>
					<span
						aria-hidden
						className="size-1.5 animate-pulse rounded-full bg-status-deploying motion-reduce:animate-none"
					/>
					Taking a new preview…
				</span>
			)}
		</div>
	);
}

function History({
	rows,
	selectedId,
	onSelect,
	onCompare,
}: {
	rows: PreviewRow[];
	selectedId: string;
	onSelect: (deploymentId: string) => void;
	onCompare?: () => void;
}) {
	return (
		<div className="flex min-w-0 flex-col gap-1">
			<div className="flex items-center gap-2 text-xs text-muted-foreground">
				<span>Recent deploys</span>
				{onCompare && (
					<Button variant="ghost" size="xs" onClick={onCompare}>
						Compare
					</Button>
				)}
			</div>
			<ToggleGroup
				aria-label="Previews of recent deploys"
				value={[selectedId]}
				onValueChange={(value) => value[0] && onSelect(value[0])}
				deselectable={false}
				className="no-scrollbar -mx-1 flex gap-0.5 overflow-x-auto overflow-y-hidden overscroll-x-contain px-1 pt-0.5 pb-1"
			>
				{rows.map((row) => (
					<Toggle
						key={row.deploymentId}
						value={row.deploymentId}
						aria-label={`${takenOnAmong(row, rows)}, ${
							row.status === "done"
								? diffPair(row)
								: row.status === "pending"
									? "taking a preview"
									: (row.error ?? row.status)
						}`}
						className="group/shot flex w-[76px] shrink-0 cursor-pointer flex-col gap-1 rounded-md p-1 text-left outline-none transition-colors duration-100 hover:bg-muted/60 hover:duration-0 focus-visible:ring-2 focus-visible:ring-ring/60 data-pressed:bg-muted"
					>
						<span className="block aspect-[16/10] w-full overflow-hidden rounded-[4px] border border-border/70 bg-muted group-data-pressed/shot:border-foreground/40">
							{row.status === "done" ||
							(row.status === "pending" && row.capturedAt) ? (
								<img
									src={previewSrc(row, "desktop-thumb.webp")}
									alt=""
									loading="lazy"
									decoding="async"
									width={68}
									height={42}
									className="size-full object-cover object-top"
								/>
							) : row.status === "pending" ? (
								<span className="block size-full animate-pulse bg-muted motion-reduce:animate-none" />
							) : (
								<span className="grid size-full place-items-center text-muted-foreground/70">
									<ImageOff className="size-3.5" aria-hidden />
								</span>
							)}
						</span>
						<span className="truncate px-0.5 text-[11px] leading-tight text-muted-foreground tabular-nums">
							{shortTaken(row)}
						</span>
					</Toggle>
				))}
			</ToggleGroup>
		</div>
	);
}
