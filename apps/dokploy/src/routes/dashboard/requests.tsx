import { createFileRoute, redirect } from "@tanstack/react-router";
import { ShowRequests } from "~/components/dashboard/requests/show-requests";

export const Route = createFileRoute("/dashboard/requests")({
	beforeLoad: async ({ context }) => {
		if (await context.trpc.settings.isCloud.ensureData()) {
			throw redirect({ to: "/dashboard/home" });
		}
		// Every call behind this page is owner/admin-only.
		const user = await context.trpc.user.get.ensureData().catch(() => null);
		if (user?.role !== "owner" && user?.role !== "admin") {
			throw redirect({ to: "/dashboard/home" });
		}
	},
	component: Requests,
});

function Requests() {
	return <ShowRequests />;
}
