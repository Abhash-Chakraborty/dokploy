import { createFileRoute, redirect } from "@tanstack/react-router";
import { ShowBillingInvoices } from "~/components/dashboard/settings/billing/show-billing-invoices";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/settings/invoices")({
	beforeLoad: async ({ context }) => {
		const isCloud = await context.trpc.settings.isCloud.ensureData();
		if (!isCloud) {
			throw redirect({ to: "/dashboard/home" });
		}
		const user = await context.trpc.user.get.ensureData().catch(() => null);
		if (user?.role !== "owner") {
			throw redirect({ to: "/" });
		}
	},
	head: ({ matches }) => pageTitle(matches, "Invoices"),
	component: Page,
});

function Page() {
	return <ShowBillingInvoices />;
}
