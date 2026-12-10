import { createFileRoute, redirect } from "@tanstack/react-router";
import { ShowLogDrains } from "~/components/dashboard/settings/log-drains/show-log-drains";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/settings/log-drains")({
	beforeLoad: async ({ context }) => {
		const member = await context.trpc.user.get.ensureData().catch(() => null);
		if (member?.role !== "owner" && member?.role !== "admin") {
			throw redirect({ to: "/dashboard/settings/profile" });
		}
	},
	head: ({ matches }) => pageTitle(matches, "Log Drains"),
	component: Page,
});

function Page() {
	return (
		<div className="flex flex-col gap-4 w-full">
			<ShowLogDrains />
		</div>
	);
}
