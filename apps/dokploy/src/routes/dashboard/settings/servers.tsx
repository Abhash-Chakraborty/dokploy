import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/dashboard/settings/servers")({
	validateSearch: (
		search: Record<string, unknown>,
	): { success?: boolean; terminal?: string } => ({
		success:
			search.success === true || search.success === "true" ? true : undefined,
		terminal: typeof search.terminal === "string" ? search.terminal : undefined,
	}),
	beforeLoad: ({ search }) => {
		throw redirect({ to: "/dashboard/servers", search, replace: true });
	},
});
