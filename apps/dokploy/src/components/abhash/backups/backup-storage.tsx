import { formatDistanceToNow } from "date-fns";
import { RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Bento, Section, StatTile } from "~/components/shared/layout";
import { ListSkeleton } from "~/components/shared/skeletons";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { cn } from "~/lib/utils";
import { api, type RouterOutputs } from "~/utils/api";

type Overview = RouterOutputs["abhashBackups"]["storage"];
type Destination = Overview["destinations"][number];

const UNITS = ["B", "KB", "MB", "GB", "TB"];

export const formatSize = (bytes: number | null | undefined) => {
	if (bytes === null || bytes === undefined) return "—";
	let value = Math.abs(bytes);
	let unit = 0;
	while (value >= 1024 && unit < UNITS.length - 1) {
		value /= 1024;
		unit += 1;
	}
	const text = `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${UNITS[unit]}`;
	return bytes < 0 ? `-${text}` : text;
};

const money = (value: number | null) =>
	value === null ? "—" : `$${value.toFixed(2)}`;

const Sparkline = ({ points }: { points: { bytes: number }[] }) => {
	if (points.length < 2) return null;
	const max = Math.max(...points.map((point) => point.bytes));
	const min = Math.min(...points.map((point) => point.bytes));
	const range = max - min || 1;
	const path = points
		.map(
			(point, index) =>
				`${((index / (points.length - 1)) * 60).toFixed(1)},${(18 - ((point.bytes - min) / range) * 16).toFixed(1)}`,
		)
		.join(" ");
	return (
		<svg
			viewBox="0 0 60 20"
			className="h-5 w-15 shrink-0 text-primary"
			aria-hidden
		>
			<polyline
				points={path}
				fill="none"
				stroke="currentColor"
				strokeWidth="1.5"
				strokeLinejoin="round"
			/>
		</svg>
	);
};

const PriceInput = ({ destination }: { destination: Destination }) => {
	const utils = api.useUtils();
	const save = api.abhashBackups.setStoragePrice.useMutation();
	const [value, setValue] = useState(
		destination.pricePerGb === null ? "" : String(destination.pricePerGb),
	);
	useEffect(() => {
		setValue(
			destination.pricePerGb === null ? "" : String(destination.pricePerGb),
		);
	}, [destination.pricePerGb]);

	const commit = async () => {
		const trimmed = value.trim();
		const next = trimmed === "" ? null : Number(trimmed);
		if (next !== null && (!Number.isFinite(next) || next < 0)) {
			toast.error("Enter a price like 0.023");
			return;
		}
		if (next === destination.pricePerGb) return;
		await save
			.mutateAsync({ destinationKey: destination.key, pricePerGb: next })
			.then(async () => {
				toast.success("Saved");
				await utils.abhashBackups.storage.invalidate();
			})
			.catch((error: Error) => toast.error(error.message));
	};

	return (
		<div className="flex items-center gap-1.5">
			<span className="text-muted-foreground">$</span>
			<Input
				aria-label={`Price per GB per month for ${destination.name}`}
				inputMode="decimal"
				placeholder="0.00"
				className="h-8 w-20 tabular-nums"
				value={value}
				onChange={(event) => setValue(event.target.value)}
				onBlur={commit}
				onKeyDown={(event) => {
					if (event.key === "Enter") event.currentTarget.blur();
				}}
			/>
		</div>
	);
};

export const BackupStorage = () => {
	const utils = api.useUtils();
	const { data, isPending } = api.abhashBackups.storage.useQuery();
	const measure = api.abhashBackups.measureStorage.useMutation();

	const run = async () => {
		await measure
			.mutateAsync()
			.then((result) => {
				utils.abhashBackups.storage.setData(undefined, result);
				toast.success("Storage measured");
			})
			.catch((error: Error) => toast.error(error.message));
	};

	const destinationName = new Map(
		(data?.destinations ?? []).map((row) => [row.key, row.name]),
	);
	const growth = (data?.destinations ?? []).reduce(
		(sum, row) => sum + (row.growth30d?.bytes ?? 0),
		0,
	);
	const hasGrowth = (data?.destinations ?? []).some((row) => row.growth30d);

	// The destinations list below has its own empty state.
	if (!isPending && (!data || data.destinations.length === 0)) return null;

	return (
		<Section
			title="Storage use"
			description={
				data?.measuredAt
					? `Measured ${formatDistanceToNow(new Date(data.measuredAt), { addSuffix: true })}. Measured again every night when background jobs are on.`
					: "Not measured yet. Measuring lists every job's files on its destination."
			}
			actions={
				<Button
					variant="outline"
					size="sm"
					isLoading={measure.isPending}
					onClick={run}
				>
					{!measure.isPending && <RefreshCw className="size-4" />}
					Measure now
				</Button>
			}
		>
			{isPending || !data ? (
				<ListSkeleton rowHeight={53} columns={4} />
			) : (
				<>
					<Bento>
						<StatTile
							label="Stored"
							value={data.measuredAt ? formatSize(data.totalBytes) : "—"}
							hint={`${data.destinations.length} destination${data.destinations.length === 1 ? "" : "s"}`}
						/>
						<StatTile
							label="Last 30 days"
							value={
								hasGrowth
									? `${growth >= 0 ? "+" : ""}${formatSize(growth)}`
									: "—"
							}
							hint={hasGrowth ? "Change in size" : "Needs two measurements"}
						/>
						<StatTile
							label="Estimated per month"
							value={money(data.monthlyCost)}
							hint={
								data.monthlyCost === null
									? "Set a price per GB below"
									: "From the price per GB you set"
							}
						/>
					</Bento>

					<div className="overflow-x-auto">
						<table className="w-full text-[13px]">
							<thead>
								<tr className="border-b border-border/60 text-left text-xs text-muted-foreground">
									<th className="h-9 pr-4 font-medium">Destination</th>
									<th className="h-9 pr-4 text-right font-medium">Size</th>
									<th className="hidden h-9 pr-4 font-medium sm:table-cell">
										30 days
									</th>
									<th className="h-9 pr-4 font-medium">Price per GB</th>
									<th className="h-9 text-right font-medium">Per month</th>
								</tr>
							</thead>
							<tbody>
								{data.destinations.map((row) => (
									<tr key={row.key} className="border-b border-border/60">
										<td className="py-2 pr-4">
											<span className="block font-medium">{row.name}</span>
											<span className="block text-xs text-muted-foreground">
												{row.kind === "s3" ? "S3" : "restic, deduplicated"}
											</span>
										</td>
										<td className="py-2 pr-4 text-right tabular-nums">
											{formatSize(row.bytes)}
										</td>
										<td className="hidden py-2 pr-4 sm:table-cell">
											<span className="flex items-center gap-2 tabular-nums">
												<Sparkline points={row.history} />
												<span
													className={cn(
														!row.growth30d && "text-muted-foreground",
													)}
												>
													{row.growth30d
														? `${row.growth30d.bytes >= 0 ? "+" : ""}${formatSize(row.growth30d.bytes)}`
														: "—"}
												</span>
											</span>
										</td>
										<td className="py-2 pr-4">
											<PriceInput destination={row} />
										</td>
										<td className="py-2 text-right tabular-nums">
											{money(row.monthlyCost)}
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>

					{data.jobs.length > 0 && (
						<div className="overflow-x-auto">
							<table className="w-full text-[13px]">
								<thead>
									<tr className="border-b border-border/60 text-left text-xs text-muted-foreground">
										<th className="h-9 pr-4 font-medium">Job</th>
										<th className="hidden h-9 pr-4 font-medium sm:table-cell">
											Destination
										</th>
										<th className="h-9 text-right font-medium">Size</th>
									</tr>
								</thead>
								<tbody>
									{[...data.jobs]
										.sort((a, b) => (b.bytes ?? -1) - (a.bytes ?? -1))
										.map((job) => (
											<tr key={job.id} className="border-b border-border/60">
												<td className="py-2 pr-4">
													<span className="block font-medium">{job.name}</span>
													<span className="block text-xs text-muted-foreground">
														{job.project ?? "Other"}
													</span>
												</td>
												<td className="hidden py-2 pr-4 sm:table-cell">
													{(job.destinationKey &&
														destinationName.get(job.destinationKey)) ??
														"—"}
												</td>
												<td className="py-2 text-right tabular-nums">
													{formatSize(job.bytes)}
													{job.deduplicated && job.bytes !== null && (
														<span className="block text-xs text-muted-foreground">
															added by its runs
														</span>
													)}
												</td>
											</tr>
										))}
								</tbody>
							</table>
						</div>
					)}
				</>
			)}
		</Section>
	);
};
