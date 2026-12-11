import { formatMb } from "@dokploy/server/monitoring/units";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
	ChartFrame,
	ChartSkeleton,
	Reading,
	SeriesLegend,
} from "~/components/dashboard/analytics/observe-ui";
import { usageTone } from "~/components/dashboard/settings/servers/fleet-cells";
import { Bento, SectionHeader } from "~/components/shared/layout";
import { Progress } from "~/components/ui/progress";
import { api } from "~/utils/api";
import { DockerBlockChart } from "./docker-block-chart";
import { DockerCpuChart } from "./docker-cpu-chart";
import { DockerDiskChart } from "./docker-disk-chart";
import { DockerDiskUsageChart } from "./docker-disk-usage-chart";
import { DockerMemoryChart } from "./docker-memory-chart";
import { DockerNetworkChart } from "./docker-network-chart";

const defaultData = {
	cpu: {
		value: "0%",
		time: "",
	},
	memory: {
		value: {
			used: 0,
			total: 0,
		},
		time: "",
	},
	block: {
		value: {
			readMb: 0,
			writeMb: 0,
		},
		time: "",
	},
	network: {
		value: {
			inputMb: 0,
			outputMb: 0,
		},
		time: "",
	},
	disk: {
		value: { diskTotal: 0, diskUsage: 0, diskUsedPercentage: 0, diskFree: 0 },
		time: "",
	},
};

interface Props {
	appName: string;
	appType?: "application" | "stack" | "docker-compose";
	/** For pages that already carry their own heading. */
	hideHeader?: boolean;
	serviceId?: string;
}
export interface DockerStats {
	cpu: {
		value: string;
		time: string;
	};
	memory: {
		value: {
			used: number;
			total: number;
		};
		time: string;
	};
	block: {
		value: {
			readMb: number;
			writeMb: number;
		};
		time: string;
	};
	network: {
		value: {
			inputMb: number;
			outputMb: number;
		};
		time: string;
	};
	disk: {
		value: {
			diskTotal: number;
			diskUsage: number;
			diskUsedPercentage: number;
			diskFree: number;
		};

		time: string;
	};
}

export type DockerStatsJSON = {
	cpu: DockerStats["cpu"][];
	memory: DockerStats["memory"][];
	block: DockerStats["block"][];
	network: DockerStats["network"][];
	disk: DockerStats["disk"][];
};

export const convertMemoryToBytes = (
	memoryString: string | undefined,
): number => {
	if (!memoryString || typeof memoryString !== "string") {
		return 0;
	}

	const value = Number.parseFloat(memoryString) || 0;
	const unit = memoryString.replace(/[0-9.]/g, "").trim();

	switch (unit) {
		case "KiB":
			return value * 1024;
		case "MiB":
			return value * 1024 * 1024;
		case "GiB":
			return value * 1024 * 1024 * 1024;
		case "TiB":
			return value * 1024 * 1024 * 1024 * 1024;
		default:
			return value;
	}
};

// Docker reports sizes like "5.95GiB"; the header shows the number large and the unit small.
const splitUnit = (raw: unknown) => {
	const match = String(raw ?? "").match(/^\s*([\d.]+)\s*(.*)$/);
	return match
		? { value: match[1], unit: match[2] || undefined }
		: { value: String(raw ?? "0"), unit: undefined };
};

export const ContainerFreeMonitoring = ({
	appName,
	appType = "application",
	hideHeader = false,
	serviceId,
}: Props) => {
	const { data, isLoading } = api.application.readAppMonitoring.useQuery(
		{ appName, serviceId },
		{
			refetchOnWindowFocus: false,
		},
	);
	const [accumulativeData, setAccumulativeData] = useState<DockerStatsJSON>({
		cpu: [],
		memory: [],
		block: [],
		network: [],
		disk: [],
	});
	const [currentData, setCurrentData] = useState<DockerStats>(defaultData);

	useEffect(() => {
		setCurrentData(defaultData);

		setAccumulativeData({
			cpu: [],
			memory: [],
			block: [],
			network: [],
			disk: [],
		});
	}, [appName]);

	useEffect(() => {
		if (!data) return;

		setCurrentData({
			cpu: data.cpu[data.cpu.length - 1] ?? currentData.cpu,
			memory: data.memory[data.memory.length - 1] ?? currentData.memory,
			block: data.block[data.block.length - 1] ?? currentData.block,
			network: data.network[data.network.length - 1] ?? currentData.network,
			disk: data.disk[data.disk.length - 1] ?? currentData.disk,
		});
		setAccumulativeData({
			block: data?.block || [],
			cpu: data?.cpu || [],
			disk: data?.disk || [],
			memory: data?.memory || [],
			network: data?.network || [],
		});
	}, [data]);

	useEffect(() => {
		if (!appName) return;

		const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
		const params = new URLSearchParams({ appName, appType });
		if (serviceId) {
			params.append("serviceId", serviceId);
		}
		const wsUrl = `${protocol}//${window.location.host}/listen-docker-stats-monitoring?${params.toString()}`;
		const ws = new WebSocket(wsUrl);

		ws.onmessage = (e) => {
			const value = JSON.parse(e.data);
			if (!value) return;

			const data = {
				cpu: value.data.cpu ?? currentData.cpu,
				memory: value.data.memory ?? currentData.memory,
				block: value.data.block ?? currentData.block,
				disk: value.data.disk ?? currentData.disk,
				network: value.data.network ?? currentData.network,
			};

			setCurrentData(data);

			const MAX_DATA_POINTS = 300;
			setAccumulativeData((prevData) => ({
				cpu: [...prevData.cpu, data.cpu].slice(-MAX_DATA_POINTS),
				memory: [...prevData.memory, data.memory].slice(-MAX_DATA_POINTS),
				block: [...prevData.block, data.block].slice(-MAX_DATA_POINTS),
				network: [...prevData.network, data.network].slice(-MAX_DATA_POINTS),
				disk: [...prevData.disk, data.disk].slice(-MAX_DATA_POINTS),
			}));
		};

		ws.onclose = (e) => {
			if (e.reason) {
				toast.error(e.reason);
			}
		};

		return () => ws.close();
	}, [appName, serviceId]);

	const showSkeleton = isLoading && accumulativeData.cpu.length === 0;
	const isHost = appName === "dokploy";
	// Six host charts fit three across on very wide screens; a service's four
	// stay in pairs so no row is left with one chart.
	const wide = isHost ? "@[92rem]/bento:col-span-4" : undefined;
	const cpuPercent =
		Number.parseFloat(String(currentData.cpu.value ?? "0")) || 0;
	const memoryUsed = splitUnit(currentData.memory.value.used);
	// Docker sends memory as strings such as "5.95GiB" although the type says number.
	const memoryUsedBytes = convertMemoryToBytes(
		String(currentData.memory.value.used),
	);
	const memoryTotalBytes = convertMemoryToBytes(
		String(currentData.memory.value.total),
	);

	return (
		<div className="flex flex-col gap-4">
			{!hideHeader && (
				<SectionHeader
					title="Monitoring"
					description="Live usage of this service's containers."
				/>
			)}

			{showSkeleton ? (
				<Bento>
					<ChartSkeleton meter />
					<ChartSkeleton meter />
					{isHost && <ChartSkeleton meter />}
					{isHost && <ChartSkeleton />}
					<ChartSkeleton />
					<ChartSkeleton />
				</Bento>
			) : (
				<Bento>
					<ChartFrame
						title="CPU"
						reading={<Reading value={cpuPercent.toFixed(1)} unit="%" />}
						className={wide}
					>
						<Progress value={cpuPercent} className="h-1.5" />
						<DockerCpuChart accumulativeData={accumulativeData.cpu} />
					</ChartFrame>
					<ChartFrame
						title="Memory"
						description={`of ${String(currentData.memory.value.total || 0)}`}
						reading={
							<Reading value={memoryUsed.value} unit={memoryUsed.unit} />
						}
						className={wide}
					>
						<Progress
							value={
								memoryTotalBytes
									? (memoryUsedBytes / memoryTotalBytes) * 100
									: 0
							}
							className="h-1.5"
						/>
						<DockerMemoryChart
							accumulativeData={accumulativeData.memory}
							memoryLimitGB={memoryTotalBytes / 1024 ** 3}
						/>
					</ChartFrame>
					{isHost && (
						<ChartFrame
							title="Disk space"
							description={`of ${currentData.disk.value.diskTotal} GB`}
							reading={
								<Reading
									value={currentData.disk.value.diskUsage}
									unit="GB"
									className={
										currentData.disk.value.diskTotal
											? usageTone(currentData.disk.value.diskUsedPercentage)
											: undefined
									}
								/>
							}
							className={wide}
						>
							<Progress
								value={currentData.disk.value.diskUsedPercentage}
								className="h-1.5"
							/>
							<DockerDiskChart
								accumulativeData={accumulativeData.disk}
								diskTotal={currentData.disk.value.diskTotal}
							/>
						</ChartFrame>
					)}
					{isHost && <DockerDiskUsageChart className={wide} />}
					<ChartFrame
						title="Block I/O"
						description={
							<SeriesLegend
								items={[
									{
										label: "Read",
										value: formatMb(currentData.block.value.readMb),
										color: "hsl(var(--chart-1))",
									},
									{
										label: "Write",
										value: formatMb(currentData.block.value.writeMb),
										color: "hsl(var(--chart-2))",
									},
								]}
							/>
						}
						className={wide}
					>
						<DockerBlockChart accumulativeData={accumulativeData.block} />
					</ChartFrame>
					<ChartFrame
						title="Network I/O"
						description={
							<SeriesLegend
								items={[
									{
										label: "In",
										value: formatMb(currentData.network.value.inputMb),
										color: "hsl(var(--chart-1))",
									},
									{
										label: "Out",
										value: formatMb(currentData.network.value.outputMb),
										color: "hsl(var(--chart-2))",
									},
								]}
							/>
						}
						className={wide}
					>
						<DockerNetworkChart accumulativeData={accumulativeData.network} />
					</ChartFrame>
				</Bento>
			)}
		</div>
	);
};
