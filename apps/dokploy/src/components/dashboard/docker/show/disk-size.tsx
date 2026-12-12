import {
	type ContainerDisk,
	sumDisk,
} from "@dokploy/server/utils/docker/container-disk";
import { Skeleton } from "~/components/ui/skeleton";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "~/components/ui/tooltip";

/** What the containers table passes to its cells about disk use. */
export type ContainersTableMeta = {
	disk?: Record<string, ContainerDisk>;
	diskPending: boolean;
	diskFailed: boolean;
};

export const formatBytes = (bytes: number) => {
	if (!bytes) return "0 B";
	const units = ["B", "KB", "MB", "GB", "TB"];
	const exponent = Math.min(
		Math.floor(Math.log(bytes) / Math.log(1024)),
		units.length - 1,
	);
	const value = bytes / 1024 ** exponent;
	return `${value >= 10 || exponent === 0 ? Math.round(value) : value.toFixed(1)} ${units[exponent]}`;
};

const Line = ({ label, value }: { label: string; value: string }) => (
	<div className="flex justify-between gap-4">
		<span className="text-muted-foreground">{label}</span>
		<span className="tabular-nums">{value}</span>
	</div>
);

/**
 * Disk use of one container or of an app's containers: writable layers, logs
 * and volumes, with images listed apart because other containers share them.
 */
export const DiskSize = ({
	disks,
	meta,
}: {
	disks: (ContainerDisk | undefined)[];
	meta: ContainersTableMeta | undefined;
}) => {
	if (!meta || meta.diskPending) {
		return <Skeleton className="h-4 w-14" aria-label="Measuring disk use" />;
	}
	const known = disks.filter((disk): disk is ContainerDisk => !!disk);
	if (meta.diskFailed || known.length === 0) {
		return (
			<span
				className="text-muted-foreground"
				title="Docker didn't report disk use for this"
			>
				—
			</span>
		);
	}
	const totals = sumDisk(disks);
	const single = disks.length === 1 ? known[0] : undefined;
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<span
					// biome-ignore lint/a11y/noNoninteractiveTabindex: the breakdown opens on focus too
					tabIndex={0}
					className="cursor-default rounded-sm tabular-nums underline decoration-dotted decoration-muted-foreground/50 underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
				>
					{formatBytes(totals.totalBytes)}
					{totals.complete ? "" : "+"}
				</span>
			</TooltipTrigger>
			<TooltipContent className="flex-col items-stretch gap-0.5">
				<Line
					label="Writable layer"
					value={formatBytes(totals.writableBytes)}
				/>
				<Line label="Logs" value={formatBytes(totals.logBytes)} />
				{single?.volumes ? (
					single.volumes.map((volume) => (
						<Line
							key={volume.name}
							label={`Volume ${volume.name}${volume.shared ? " (shared)" : ""}`}
							value={volume.bytes === null ? "?" : formatBytes(volume.bytes)}
						/>
					))
				) : (
					<Line label="Volumes" value={formatBytes(totals.volumeBytes)} />
				)}
				{totals.imageBytes > 0 && (
					<Line
						label={
							single?.image
								? `Image ${single.image.name} (shared)`
								: "Images (shared)"
						}
						value={formatBytes(totals.imageBytes)}
					/>
				)}
				{!totals.complete && (
					<p className="pt-1 text-muted-foreground">
						Some sizes were missing, so the total is a lower bound.
					</p>
				)}
				<p className="pt-1 text-muted-foreground">
					The total leaves out images, since other containers use them too.
				</p>
			</TooltipContent>
		</Tooltip>
	);
};
