import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/dashboard/command-center")({
	beforeLoad: () => {
		throw redirect({ to: "/dashboard/servers", replace: true });
	},
});
