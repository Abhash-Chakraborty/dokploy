import { Link } from "@tanstack/react-router";
import { Toggle, ToggleGroup } from "@ui-sdk/react/toggle";
import { Camera, ExternalLink, ImageOff, Settings2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button, buttonVariants } from "~/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "~/components/ui/card";
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";
import {
	capturedAgo,
	capturedOn,
	capturedOnAmong,
	diffSentence,
	diffShort,
	hostOf,
	type PreviewRow,
	previewSrc,
} from "./format";
import { PreviewCompare } from "./preview-compare";

type Props = { serviceId: string; type: "application" | "compose" };

const POLL_AFTER_CAPTURE_MS = 2 * 60 * 1000;

export function ServicePreview({ serviceId, type }: Props) {
	const utils = api.useUtils();
	const [pollUntil, setPollUntil] = useState(0);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [comparing, setComparing] = useState(false);

	const { data: permissions } = api.user.getPermissions.useQuery();
	const { data: settings } = api.previews.settings.useQuery({ serviceId });
	const { data: all, isPending } = api.previews.forService.useQuery(
		{ serviceId, type },
		{
			refetchInterval: (query) =>
				query.state.data?.some((row) => row.status === "pending") ||
				Date.now() < pollUntil
					? 5000
					: false,
		},
	);
	const { data: deployments } = api.deployment.allByType.useQuery(
		{ id: serviceId, type },
		{ enabled: !!permissions?.deployment.create },
	);

	const capture = api.previews.capture.useMutation({
		onSuccess: () => {
			setPollUntil(Date.now() + POLL_AFTER_CAPTURE_MS);
			toast.success("Taking new screenshots", {
				description: "They show up here once the site has loaded.",
			});
			void utils.previews.forService.invalidate({ serviceId, type });
		},
		onError: (error) => toast.error(error.message),
	});

	if (isPending) return null;

	const rows = (all ?? []).filter((row) => !row.previewDeploymentId);
	const done = rows.filter((row) => row.status === "done");
	const selected =
		rows.find((row) => row.deploymentId === selectedId) ??
		rows.find((row) => row.status === "done" || row.status === "pending") ??
		rows[0];
	const siteUrl = rows.find((row) => row.url)?.url;
	const lastDone = deployments?.find((d) => d.status === "done");
	const canCapture = !!permissions?.deployment.create && !!lastDone;
	const showCompare = comparing && done.length > 1;

	return (
		<Card>
			<CardHeader>
				<div className="flex flex-wrap items-center gap-x-3 gap-y-2">
					<CardTitle className="text-xl">Preview</CardTitle>
					{selected && (
						<span className="text-[13px] text-muted-foreground">
							{selected.status === "pending"
								? "Capturing now"
								: `Captured ${capturedAgo(selected)}`}
						</span>
					)}
					<div className="ml-auto flex flex-wrap items-center gap-1">
						{done.length > 1 && (
							<Toggle
								pressed={showCompare}
								onPressedChange={setComparing}
								className={cn(
									buttonVariants({ variant: "ghost", size: "sm" }),
									"data-pressed:bg-accent data-pressed:text-foreground",
								)}
							>
								Compare
							</Toggle>
						)}
						{siteUrl && (
							<Button asChild variant="ghost" size="sm">
								<a href={siteUrl} target="_blank" rel="noreferrer">
									<ExternalLink />
									Open site
								</a>
							</Button>
						)}
						{canCapture && (
							<Button
								variant="outline"
								size="sm"
								isLoading={capture.isPending}
								onClick={() =>
									capture.mutate({ deploymentId: lastDone.deploymentId })
								}
							>
								{!capture.isPending && <Camera />}
								{rows.length > 0 ? "Capture again" : "Capture now"}
							</Button>
						)}
						{permissions?.service.create && (
							<Button
								asChild
								variant="ghost"
								size="icon-sm"
								aria-label="Preview settings"
								title="Preview settings"
							>
								<Link
									to="."
									search={{ tab: "advanced" }}
									hash="preview-settings"
								>
									<Settings2 />
								</Link>
							</Button>
						)}
					</div>
				</div>
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				{!selected ? (
					<p className="text-[13px] text-muted-foreground">
						{settings?.enabled === false
							? "Previews are off for this service, so deploys are not screenshotted."
							: "No screenshots yet. Dokploy takes a desktop and a phone screenshot of the domain after each successful deploy."}
					</p>
				) : showCompare ? (
					<PreviewCompare
						key={selected.deploymentId}
						rows={done}
						initialAfter={
							selected.status === "done" ? selected.deploymentId : undefined
						}
					/>
				) : (
					<Stills row={selected} />
				)}
				{!showCompare && rows.length > 1 && selected && (
					<History
						rows={rows}
						selectedId={selected.deploymentId}
						onSelect={setSelectedId}
					/>
				)}
			</CardContent>
		</Card>
	);
}

function Stills({ row }: { row: PreviewRow }) {
	if (row.status === "failed" || row.status === "skipped") {
		return (
			<div className="flex items-start gap-3 text-[13px]">
				<ImageOff className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
				<div className="flex flex-col gap-0.5">
					<span className="font-medium">
						{row.status === "failed"
							? "The screenshot failed"
							: "This deploy was not screenshotted"}
					</span>
					<span className="text-muted-foreground">
						{row.error ?? "No reason was recorded."}
						{row.url && ` (${hostOf(row.url)})`}
					</span>
				</div>
			</div>
		);
	}

	const pending = row.status === "pending" && !row.capturedAt;
	const still = "overflow-hidden rounded-lg border border-border/70 bg-muted";

	return (
		<div className="flex flex-wrap items-start gap-4">
			<div className="flex w-full items-start gap-3 sm:w-auto sm:gap-4">
				{pending ? (
					<>
						<div
							className={cn(
								still,
								"aspect-[16/10] min-w-0 flex-1 animate-pulse sm:w-[512px] sm:flex-none motion-reduce:animate-none",
							)}
						/>
						<div
							className={cn(
								still,
								"aspect-[390/844] w-[24%] animate-pulse sm:w-[148px] motion-reduce:animate-none",
							)}
						/>
					</>
				) : (
					<>
						<a
							href={previewSrc(row, "desktop.webp")}
							target="_blank"
							rel="noreferrer"
							className={cn(
								still,
								"block aspect-[16/10] min-w-0 flex-1 outline-none focus-visible:ring-2 focus-visible:ring-ring/60 sm:w-[512px] sm:flex-none",
							)}
						>
							<img
								src={previewSrc(row, "desktop.webp")}
								srcSet={`${previewSrc(row, "desktop-thumb.webp")} 480w, ${previewSrc(row, "desktop.webp")} 1440w`}
								sizes="(min-width: 640px) 512px, 70vw"
								alt={`Desktop screenshot of ${hostOf(row.url)}, opens full size`}
								width={512}
								height={320}
								decoding="async"
								className="size-full object-cover object-top"
							/>
						</a>
						<a
							href={previewSrc(row, "mobile.webp")}
							target="_blank"
							rel="noreferrer"
							className={cn(
								still,
								"block aspect-[390/844] w-[24%] outline-none focus-visible:ring-2 focus-visible:ring-ring/60 sm:w-[148px]",
							)}
						>
							<img
								src={previewSrc(row, "mobile-thumb.webp")}
								srcSet={`${previewSrc(row, "mobile-thumb.webp")} 240w, ${previewSrc(row, "mobile.webp")} 780w`}
								sizes="(min-width: 640px) 148px, 24vw"
								alt={`Phone screenshot of ${hostOf(row.url)}, opens full size`}
								width={148}
								height={320}
								decoding="async"
								className="size-full object-cover object-top"
							/>
						</a>
					</>
				)}
			</div>
			<dl className="grid min-w-56 flex-1 grid-cols-[auto_1fr] content-start gap-x-4 gap-y-1.5 text-[13px]">
				{row.title && (
					<>
						<dt className="text-muted-foreground">Page</dt>
						<dd className="truncate">{row.title}</dd>
					</>
				)}
				{row.url && (
					<>
						<dt className="text-muted-foreground">Address</dt>
						<dd className="truncate">
							<a
								href={row.url}
								target="_blank"
								rel="noreferrer"
								className="underline-offset-2 hover:underline"
							>
								{hostOf(row.url)}
							</a>
						</dd>
					</>
				)}
				{!pending && (
					<>
						<dt className="text-muted-foreground">Captured</dt>
						<dd>
							{capturedOn(row)}
							<span className="text-muted-foreground">
								{" "}
								· {capturedAgo(row)}
							</span>
						</dd>
					</>
				)}
				{!pending && (
					<>
						<dt className="text-muted-foreground">Desktop</dt>
						<dd>{diffSentence(row.desktopDiff)}</dd>
						<dt className="text-muted-foreground">Phone</dt>
						<dd>{diffSentence(row.mobileDiff)}</dd>
					</>
				)}
				{!pending && (row.httpStatus || row.durationMs) && (
					<>
						<dt className="text-muted-foreground">Response</dt>
						<dd className="tabular-nums">
							{[
								row.httpStatus && `HTTP ${row.httpStatus}`,
								row.durationMs &&
									`captured in ${(row.durationMs / 1000).toFixed(1)} s`,
							]
								.filter(Boolean)
								.join(" · ")}
						</dd>
					</>
				)}
			</dl>
		</div>
	);
}

function History({
	rows,
	selectedId,
	onSelect,
}: {
	rows: PreviewRow[];
	selectedId: string;
	onSelect: (deploymentId: string) => void;
}) {
	return (
		<ToggleGroup
			aria-label="Earlier screenshots"
			value={[selectedId]}
			onValueChange={(value) => value[0] && onSelect(value[0])}
			deselectable={false}
			className="-mx-1 flex gap-1 overflow-x-auto px-1 pt-1 pb-1.5"
		>
			{rows.map((row) => (
				<Toggle
					key={row.deploymentId}
					value={row.deploymentId}
					aria-label={`${capturedOnAmong(row, rows)}, ${
						row.status === "done"
							? diffSentence(row.desktopDiff)
							: row.status === "pending"
								? "capturing"
								: (row.error ?? row.status)
					}`}
					className="group/shot flex w-[124px] shrink-0 cursor-pointer flex-col gap-1 rounded-md p-1 text-left outline-none transition-colors duration-100 hover:bg-muted/60 hover:duration-0 focus-visible:ring-2 focus-visible:ring-ring/60 data-pressed:bg-muted"
				>
					<span className="block aspect-[16/10] w-full overflow-hidden rounded-[4px] border border-border/70 bg-muted group-data-pressed/shot:border-foreground/40">
						{row.status === "done" ? (
							<img
								src={previewSrc(row, "desktop-thumb.webp")}
								alt=""
								loading="lazy"
								decoding="async"
								width={96}
								height={60}
								className="size-full object-cover object-top"
							/>
						) : row.status === "pending" ? (
							<span className="block size-full animate-pulse bg-muted motion-reduce:animate-none" />
						) : (
							<span className="grid size-full place-items-center text-muted-foreground/70">
								<ImageOff className="size-3.5" />
							</span>
						)}
					</span>
					<span className="flex flex-col px-0.5 text-[11px] leading-tight text-muted-foreground tabular-nums">
						<span className="truncate text-foreground/80">
							{capturedOnAmong(row, rows)}
						</span>
						<span className="truncate">
							{row.status === "done"
								? diffShort(row.desktopDiff)
								: row.status === "pending"
									? "Capturing"
									: row.status === "failed"
										? "Failed"
										: "Skipped"}
						</span>
					</span>
				</Toggle>
			))}
		</ToggleGroup>
	);
}
