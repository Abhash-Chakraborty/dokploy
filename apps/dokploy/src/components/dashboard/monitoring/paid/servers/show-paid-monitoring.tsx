import { TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import {
	ChartSkeleton,
	Stat,
	StatStrip,
	StatStripSkeleton,
} from "~/components/dashboard/analytics/observe-ui";
import { Bento, EmptyState } from "~/components/shared/layout";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { api } from "~/utils/api";
import { CPUChart } from "./cpu-chart";
import { DiskChart } from "./disk-chart";
import { MemoryChart } from "./memory-chart";
import { NetworkChart } from "./network-chart";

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

interface SystemMetrics {
	cpu: string;
	cpuModel: string;
	cpuCores: number;
	cpuPhysicalCores: number;
	cpuSpeed: number;
	os: string;
	distro: string;
	kernel: string;
	arch: string;
	memUsed: string;
	memUsedGB: string;
	memTotal: string;
	uptime: number;
	diskUsed: string;
	totalDisk: string;
	networkIn: string;
	networkOut: string;
	timestamp: string;
}

interface Props {
	BASE_URL?: string;
	token?: string;
}

export const ShowPaidMonitoring = ({
	BASE_URL = process.env.NEXT_PUBLIC_METRICS_URL ||
		"http://localhost:3001/metrics",
	token = process.env.NEXT_PUBLIC_METRICS_TOKEN || "my-token",
}: Props) => {
	const [historicalData, setHistoricalData] = useState<SystemMetrics[]>([]);
	const [metrics, setMetrics] = useState<SystemMetrics>({} as SystemMetrics);
	const [dataPoints, setDataPoints] =
		useState<keyof typeof DATA_POINTS_OPTIONS>("50");
	const [refreshInterval, setRefreshInterval] = useState<string>("5000");

	const {
		data,
		isLoading,
		error: queryError,
	} = api.server.getServerMetrics.useQuery(
		{
			url: BASE_URL,
			token,
			dataPoints,
		},
		{
			refetchInterval:
				dataPoints === "all" ? undefined : Number.parseInt(refreshInterval),
			enabled: true,
		},
	);

	useEffect(() => {
		if (!data) return;

		const formattedData = data.map((metric: SystemMetrics) => ({
			timestamp: metric.timestamp,
			cpu: Number.parseFloat(metric.cpu),
			cpuModel: metric.cpuModel,
			cpuCores: metric.cpuCores,
			cpuPhysicalCores: metric.cpuPhysicalCores,
			cpuSpeed: metric.cpuSpeed,
			os: metric.os,
			distro: metric.distro,
			kernel: metric.kernel,
			arch: metric.arch,
			memUsed: Number.parseFloat(metric.memUsed),
			memUsedGB: Number.parseFloat(metric.memUsedGB),
			memTotal: Number.parseFloat(metric.memTotal),
			networkIn: Number.parseFloat(metric.networkIn),
			networkOut: Number.parseFloat(metric.networkOut),
			diskUsed: Number.parseFloat(metric.diskUsed),
			totalDisk: Number.parseFloat(metric.totalDisk),
			uptime: metric.uptime,
		}));

		// @ts-expect-error
		setHistoricalData(formattedData);
		// @ts-expect-error
		setMetrics(formattedData[formattedData.length - 1] || {});
	}, [data]);

	const formatUptime = (seconds: number): string => {
		const days = Math.floor(seconds / (24 * 60 * 60));
		const hours = Math.floor((seconds % (24 * 60 * 60)) / (60 * 60));
		const minutes = Math.floor((seconds % (60 * 60)) / 60);

		return `${days}d ${hours}h ${minutes}m`;
	};

	if (isLoading) {
		return (
			<Bento>
				<StatStripSkeleton />
				<ChartSkeleton />
				<ChartSkeleton />
				<ChartSkeleton />
				<ChartSkeleton />
			</Bento>
		);
	}

	if (queryError) {
		return (
			<EmptyState
				icon={TriangleAlert}
				title="Couldn't fetch metrics"
				description={
					<span className="flex flex-col gap-1">
						<span className="whitespace-pre-line text-destructive">
							{queryError instanceof Error
								? queryError.message
								: "Failed to fetch metrics. Check that your monitoring instance is configured correctly."}
						</span>
						<span className="break-all">URL: {BASE_URL}</span>
					</span>
				}
			/>
		);
	}

	return (
		<div className="flex w-full flex-col gap-4">
			<div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
				<h2 className="text-base leading-6 font-semibold tracking-tight">
					System monitoring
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

			<Bento>
				<StatStrip>
					<Stat
						label="Uptime"
						value={formatUptime(metrics.uptime || 0)}
						caption={
							metrics.distro
								? `${metrics.distro} · kernel ${metrics.kernel} (${metrics.arch})`
								: undefined
						}
					/>
					<Stat
						label="CPU"
						value={`${metrics.cpu}%`}
						caption={
							metrics.cpuModel
								? `${metrics.cpuPhysicalCores} cores (${metrics.cpuCores} threads) @ ${metrics.cpuSpeed} GHz · ${metrics.cpuModel}`
								: undefined
						}
					/>
					<Stat
						label="Memory"
						value={`${metrics.memUsedGB} GB`}
						caption={`of ${metrics.memTotal} GB`}
					/>
					<Stat label="Disk" value={`${metrics.diskUsed}%`} />
				</StatStrip>
				<CPUChart data={historicalData} />
				<MemoryChart data={historicalData} />
				<DiskChart data={metrics} />
				<NetworkChart data={historicalData} />
			</Bento>
		</div>
	);
};
