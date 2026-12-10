import { createFileRoute, redirect } from "@tanstack/react-router";
import { EnginesPage } from "~/components/abhash/engines/engines-page";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/settings/engines")({
	beforeLoad: async ({ context }) => {
		const member = await context.trpc.user.get.ensureData().catch(() => null);
		if (!member || member.role === "member") {
			throw redirect({ to: "/" });
		}
	},
	loader: async ({ context }) => {
		await context.trpc.engines.catalog.prefetch();
	},
	head: ({ matches }) => pageTitle(matches, "Databases and services"),
	component: Page,
});

function Page() {
	return (
		<div className="flex w-full flex-col gap-4">
			<EnginesPage />
		</div>
	);
}
