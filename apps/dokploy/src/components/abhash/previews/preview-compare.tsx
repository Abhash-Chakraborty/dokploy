import {
	SegmentedControl,
	SegmentedControlIndicator,
	SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import {
	Slider,
	SliderControl,
	SliderThumb,
	SliderTrack,
} from "@ui-sdk/react/slider";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { cn } from "~/lib/utils";
import {
	diffSentence,
	type PreviewDevice,
	type PreviewRow,
	previewSrc,
	takenOnAmong,
} from "./format";

export function DeviceSwitch({
	value,
	onChange,
}: {
	value: PreviewDevice;
	onChange: (device: PreviewDevice) => void;
}) {
	return (
		<SegmentedControl
			aria-label="Screen size"
			value={value}
			onValueChange={(next) => next && onChange(next as PreviewDevice)}
			className="relative isolate inline-flex h-8 items-center rounded-md bg-muted p-0.5"
		>
			<SegmentedControlIndicator
				className={cn(
					"absolute top-(--segmented-control-indicator-top) left-(--segmented-control-indicator-left) z-[-1] h-(--segmented-control-indicator-height) w-(--segmented-control-indicator-width) rounded-[5px] bg-background shadow-sm",
					"transition-[left,width] duration-160 ease-[cubic-bezier(0.34,1.3,0.64,1)] data-[activation-direction=none]:transition-none motion-reduce:transition-none not-data-visible:invisible",
				)}
			/>
			{(
				[
					["desktop", "Desktop"],
					["mobile", "Phone"],
				] as const
			).map(([device, label]) => (
				<SegmentedControlItem
					key={device}
					value={device}
					className="h-7 cursor-pointer rounded-[5px] px-2.5 text-[13px] font-medium text-muted-foreground outline-none transition-colors duration-100 hover:text-foreground hover:duration-0 focus-visible:ring-2 focus-visible:ring-ring/60 data-checked:text-foreground"
				>
					{label}
				</SegmentedControlItem>
			))}
		</SegmentedControl>
	);
}

function PreviewPicker({
	label,
	rows,
	value,
	onChange,
}: {
	label: string;
	rows: PreviewRow[];
	value: string;
	onChange: (deploymentId: string) => void;
}) {
	return (
		<div className="flex items-center gap-2 text-[13px]">
			<span className="text-muted-foreground">{label}</span>
			<Select value={value} onValueChange={onChange}>
				<SelectTrigger
					aria-label={`${label} preview`}
					className="w-auto min-w-36"
				>
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{rows.map((row) => (
						<SelectItem key={row.deploymentId} value={row.deploymentId}>
							{takenOnAmong(row, rows)}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</div>
	);
}

export function PreviewCompare({
	rows,
	initialAfter,
	onClose,
}: {
	rows: PreviewRow[];
	initialAfter?: string;
	onClose: () => void;
}) {
	const [device, setDevice] = useState<PreviewDevice>("desktop");
	const startIndex = Math.max(
		0,
		rows.findIndex((row) => row.deploymentId === initialAfter),
	);
	const [afterId, setAfterId] = useState(rows[startIndex]?.deploymentId ?? "");
	const [beforeId, setBeforeId] = useState(
		(rows[startIndex + 1] ?? rows[startIndex - 1])?.deploymentId ?? "",
	);
	const [position, setPosition] = useState(50);

	const before = rows.find((row) => row.deploymentId === beforeId);
	const after = rows.find((row) => row.deploymentId === afterId);
	if (!before || !after) return null;

	const file = device === "desktop" ? "desktop.webp" : "mobile.webp";
	const diffOf = (row: PreviewRow) =>
		device === "desktop" ? row.desktopDiff : row.mobileDiff;

	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-wrap items-center gap-x-4 gap-y-2">
				<DeviceSwitch value={device} onChange={setDevice} />
				<PreviewPicker
					label="Before"
					rows={rows}
					value={beforeId}
					onChange={setBeforeId}
				/>
				<PreviewPicker
					label="After"
					rows={rows}
					value={afterId}
					onChange={setAfterId}
				/>
				<Button variant="ghost" size="sm" onClick={onClose}>
					Done
				</Button>
			</div>
			<div className="flex flex-wrap items-start gap-x-6 gap-y-3">
				<div
					className={cn(
						"relative shrink-0 overflow-hidden rounded-lg border border-border/70 bg-muted select-none",
						device === "desktop"
							? "aspect-[16/10] w-full max-w-[760px]"
							: "aspect-[390/844] w-[min(100%,240px)]",
					)}
				>
					<img
						src={previewSrc(before, file)}
						alt={`Before: ${takenOnAmong(before, rows)}`}
						draggable={false}
						className="absolute inset-0 size-full object-cover object-top"
					/>
					<img
						src={previewSrc(after, file)}
						alt={`After: ${takenOnAmong(after, rows)}`}
						draggable={false}
						className="absolute inset-0 size-full object-cover object-top"
						style={{ clipPath: `inset(0 0 0 ${position}%)` }}
					/>
					<span className="pointer-events-none absolute top-2 left-2 rounded bg-background/85 px-1.5 py-0.5 text-[11px] font-medium">
						Before
					</span>
					<span className="pointer-events-none absolute top-2 right-2 rounded bg-background/85 px-1.5 py-0.5 text-[11px] font-medium">
						After
					</span>
					<Slider
						value={position}
						onValueChange={(value) => setPosition(value as number)}
						min={0}
						max={100}
						step={1}
						largeStep={10}
						format={{
							style: "unit",
							unit: "percent",
							maximumFractionDigits: 0,
						}}
						className="absolute inset-0"
					>
						<SliderControl className="absolute inset-0 cursor-ew-resize touch-none">
							<SliderTrack className="size-full">
								<SliderThumb
									aria-label="Divider between before and after"
									className="group/thumb top-0! h-full w-8 translate-y-0! outline-none"
								>
									<span className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-white shadow-[0_0_0_1px_rgb(0_0_0/0.25)]" />
									<span className="absolute top-1/2 left-1/2 grid h-8 w-5 -translate-1/2 place-items-center rounded-full bg-white shadow-[0_1px_4px_rgb(0_0_0/0.3)] transition-transform duration-100 group-data-dragging/thumb:scale-110 group-has-[:focus-visible]/thumb:ring-2 group-has-[:focus-visible]/thumb:ring-ring motion-reduce:transition-none">
										<span className="h-3 w-px bg-black/40 shadow-[3px_0_0_rgb(0_0_0/0.4),-3px_0_0_rgb(0_0_0/0.4)]" />
									</span>
								</SliderThumb>
							</SliderTrack>
						</SliderControl>
					</Slider>
				</div>
				<dl className="grid min-w-56 grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[13px]">
					<dt className="text-muted-foreground">Before</dt>
					<dd>
						{takenOnAmong(before, rows)}
						<span className="block text-xs text-muted-foreground">
							{diffSentence(diffOf(before))}
						</span>
					</dd>
					<dt className="text-muted-foreground">After</dt>
					<dd>
						{takenOnAmong(after, rows)}
						<span className="block text-xs text-muted-foreground">
							{diffSentence(diffOf(after))}
						</span>
					</dd>
				</dl>
			</div>
		</div>
	);
}
