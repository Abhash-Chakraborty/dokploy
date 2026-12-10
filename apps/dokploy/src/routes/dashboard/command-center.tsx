import { createFileRoute, redirect } from "@tanstack/react-router";
import { CommandCenter } from "~/components/abhash/fleet/command-center";
import { PageContainer } from "~/components/shared/page-header";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/command-center")({
	beforeLoad: async ({ context }) => {
		const member = await context.trpc.user.get.ensureData().catch(() => null);
		if (!member || member.role === "member") {
			throw redirect({ to: "/" });
		}
	},
	loader: async ({ context }) => {
		await context.trpc.fleet.list.prefetch();
	},
	head: ({ matches }) => pageTitle(matches, "Command centre"),
	component: Page,
});

function Page() {
	return (
		<PageContainer className="pb-10">
			<CommandCenter />
		</PageContainer>
	);
}
