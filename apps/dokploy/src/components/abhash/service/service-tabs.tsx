import { TabsList, TabsTrigger } from "~/components/ui/tabs";

// One order for every service type, by how often each tab is opened. Values
// are the `?tab=` search params, so they must not change.
const SERVICE_TABS = [
	{ value: "general", label: "General" },
	{ value: "deployments", label: "Deployments" },
	{ value: "logs", label: "Logs" },
	{ value: "environment", label: "Environment" },
	{ value: "domains", label: "Domains" },
	{ value: "monitoring", label: "Monitoring" },
	{ value: "backups", label: "Backups" },
	{ value: "volume-backups", label: "Backups" },
	{ value: "schedules", label: "Schedules" },
	{ value: "containers", label: "Containers" },
	{ value: "preview-deployments", label: "Preview deployments" },
	{ value: "patches", label: "Patches" },
	{ value: "advanced", label: "Advanced" },
] as const;

export type ServiceTab = (typeof SERVICE_TABS)[number]["value"];

export function ServiceTabsList({
	show,
}: {
	show: Partial<Record<ServiceTab, unknown>>;
}) {
	return (
		<TabsList>
			{SERVICE_TABS.filter((tab) => show[tab.value]).map((tab) => (
				<TabsTrigger key={tab.value} value={tab.value}>
					{tab.label}
				</TabsTrigger>
			))}
		</TabsList>
	);
}
