import { Loader2, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { Stat, StatStrip } from "~/components/dashboard/analytics/observe-ui";
import { EmptyState, KeyValue, KeyValueList } from "~/components/shared/layout";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { api } from "~/utils/api";
import { ContainerBlockChart } from "./container-block-chart";
import { ContainerCPUChart } from "./container-cpu-chart";
import { ContainerMemoryChart } from "./container-memory-chart";
import { ContainerNetworkChart } from "./container-network-chart";

const REFRESH_INTERVALS = {
	"5000": "5 Seconds",
	"10000": "10 Seconds",
	"20000": "20 Seconds",
	"30000": "30 Seconds",
} as const;

const DATA_POINTS_OPTIONS = {
	"50": "50 points",
	"200": "200 points",
	"500": "500 points",
	"800": "800 points",
	"1200": "1200 points",
	"1600": "1600 points",
	"2000": "2000 points",
	all: "All points",
} as const;

interface ContainerMetric {
	timestamp: string;
	CPU: number;
	Memory: {
		percentage: number;
		used: number;
		total: number;
		unit: string;
		usedUnit: string;
		totalUnit: string;
	};
	Network: {
		input: number;
		output: number;
		inputUnit: string;
		outputUnit: string;
	};
	BlockIO: {
		read: number;
		write: number;
		readUnit: string;
		writeUnit: string;
	};
	Container: string;
	ID: string;
	Name: string;
}

interface Props {
	appName: string;
	baseUrl: string;
	token: string;
}

export const ContainerPaidMonitoring = ({ appName, baseUrl, token }: Props) => {
	const [historicalData, setHistoricalData] = useState<ContainerMetric[]>([]);
	const [metrics, setMetrics] = useState<ContainerMetric>(
		{} as ContainerMetric,
	);
	const [dataPoints, setDataPoints] =
		useState<keyof typeof DATA_POINTS_OPTIONS>("50");
	const [refreshInterval, setRefreshInterval] = useState<string>("5000");

	const {
		data,
		isLoading,
		error: queryError,
	} = api.user.getContainerMetrics.useQuery(
		{
			url: baseUrl,
			token,
			dataPoints,
			appName,
		},
		{
			refetchInterval:
				dataPoints === "all" ? undefined : Number.parseInt(refreshInterval),
			enabled: !!appName,
		},
	);

	useEffect(() => {
		if (!data) return;

		// @ts-expect-error
		setHistoricalData(data);
		// @ts-expect-error
		setMetrics(data[data.length - 1]);
	}, [data]);

	if (isLoading) {
		return (
			<div className="flex h-[400px] w-full items-center justify-center rounded-lg border border-border">
				<Loader2 className="size-6 animate-spin text-muted-foreground" />
			</div>
		);
	}

	if (queryError) {
		return (
			<EmptyState
				icon={TriangleAlert}
				title={
					<>
						Couldn't fetch metrics for{" "}
						<span className="font-mono">{appName}</span>
					</>
				}
				description={
					<span className="flex flex-col gap-1">
						<span className="whitespace-pre-line text-destructive">
							{queryError instanceof Error
								? queryError.message
								: "Failed to fetch metrics. Check that your monitoring instance is configured correctly."}
						</span>
						<span className="break-all">URL: {baseUrl}</span>
					</span>
				}
			/>
		);
	}

	return (
		<>
			<div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
				<h2 className="text-base leading-6 font-semibold tracking-tight">
					Container monitoring
				</h2>
				<div className="flex flex-wrap items-center gap-2">
					<Select
						value={dataPoints}
						onValueChange={(value: keyof typeof DATA_POINTS_OPTIONS) =>
							setDataPoints(value)
						}
					>
						<SelectTrigger className="w-36" aria-label="Data points">
							<SelectValue placeholder="Select points" />
						</SelectTrigger>
						<SelectContent>
							{Object.entries(DATA_POINTS_OPTIONS).map(([value, label]) => (
								<SelectItem key={value} value={value}>
									{label}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<Select
						value={refreshInterval}
						onValueChange={(value: keyof typeof REFRESH_INTERVALS) =>
							setRefreshInterval(value)
						}
					>
						<SelectTrigger className="w-40" aria-label="Refresh interval">
							<SelectValue placeholder="Select interval" />
						</SelectTrigger>
						<SelectContent>
							{Object.entries(REFRESH_INTERVALS).map(([value, label]) => (
								<SelectItem key={value} value={value}>
									Every {label.toLowerCase()}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>
			</div>

			<StatStrip>
				<Stat label="CPU" value={`${metrics.CPU}%`} />
				<Stat
					label="Memory"
					value={`${metrics?.Memory?.percentage}%`}
					caption={`${metrics?.Memory?.used} ${metrics?.Memory?.unit} of ${metrics?.Memory?.total} ${metrics?.Memory?.unit}`}
				/>
				<Stat
					label="Network in"
					value={`${metrics?.Network?.input} ${metrics?.Network?.inputUnit}`}
					caption={`Out ${metrics?.Network?.output} ${metrics?.Network?.outputUnit}`}
				/>
				<Stat
					label="Block read"
					value={`${metrics?.BlockIO?.read} ${metrics?.BlockIO?.readUnit}`}
					caption={`Write ${metrics?.BlockIO?.write} ${metrics?.BlockIO?.writeUnit}`}
				/>
			</StatStrip>

			<KeyValueList>
				<KeyValue label="Container ID">
					<span className="truncate font-mono text-[13px]">{metrics.ID}</span>
				</KeyValue>
				<KeyValue label="Name">
					<span className="truncate">{metrics.Name}</span>
				</KeyValue>
			</KeyValueList>

			<div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
				<ContainerCPUChart data={historicalData} />
				<ContainerMemoryChart data={historicalData} />
				<ContainerBlockChart data={historicalData} />
				<ContainerNetworkChart data={historicalData} />
			</div>
		</>
	);
};
