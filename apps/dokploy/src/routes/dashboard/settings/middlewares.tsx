import { createFileRoute, redirect } from "@tanstack/react-router";
import { MiddlewaresPage } from "~/components/abhash/middlewares/middlewares-page";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/settings/middlewares")({
	beforeLoad: async ({ context }) => {
		const member = await context.trpc.user.get.ensureData().catch(() => null);
		if (!member || member.role === "member") {
			throw redirect({ to: "/" });
		}
	},
	loader: async ({ context }) => {
		await context.trpc.middlewares.list.prefetch();
	},
	head: ({ matches }) => pageTitle(matches, "Middlewares"),
	component: Page,
});

function Page() {
	return (
		<div className="flex w-full flex-col gap-4">
			<MiddlewaresPage />
		</div>
	);
}
