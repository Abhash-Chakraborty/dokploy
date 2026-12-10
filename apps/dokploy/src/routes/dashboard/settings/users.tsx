import { createFileRoute, redirect } from "@tanstack/react-router";
import { OrganizationAccess } from "~/components/abhash/access/organization-access";
import { ShowProjectAssignments } from "~/components/dashboard/settings/users/project-assignments/show-project-assignments";
import { SecuritySettings } from "~/components/dashboard/settings/users/security-settings";
import { PageContainer } from "~/components/shared/page-header";
import { pageTitle } from "~/lib/head";
import { api } from "~/utils/api";

export const Route = createFileRoute("/dashboard/settings/users")({
	validateSearch: (search: Record<string, unknown>): { tab?: string } => ({
		tab: typeof search.tab === "string" ? search.tab : undefined,
	}),
	beforeLoad: async ({ context }) => {
		const permissions = await context.trpc.user.getPermissions
			.ensureData()
			.catch(() => null);
		if (permissions && !permissions.member.read) {
			throw redirect({ to: "/" });
		}
	},
	loader: async ({ context }) => {
		await Promise.all([
			context.trpc.user.get.prefetch(),
			context.trpc.settings.isCloud.prefetch(),
		]);
	},
	head: ({ matches }) => pageTitle(matches, "Members & access"),
	component: Page,
});

function Page() {
	const { data: auth } = api.user.get.useQuery();
	const isOwner = auth?.role === "owner";
	const isOwnerOrAdmin = isOwner || auth?.role === "admin";

	return (
		<PageContainer>
			<OrganizationAccess />
			{isOwnerOrAdmin && <ShowProjectAssignments />}
			{isOwner && <SecuritySettings />}
		</PageContainer>
	);
}
