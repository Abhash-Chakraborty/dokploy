import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/dashboard/settings/log-drains")({
	beforeLoad: () => {
		throw redirect({
			to: "/dashboard/settings/logs-and-metrics",
			search: { tab: "drains" },
			replace: true,
		});
	},
});
