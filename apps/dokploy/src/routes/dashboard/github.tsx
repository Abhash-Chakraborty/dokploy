import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/dashboard/github")({
	beforeLoad: () => {
		throw redirect({ to: "/dashboard/repositories" });
	},
});
