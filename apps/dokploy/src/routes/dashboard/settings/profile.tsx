import { createFileRoute } from "@tanstack/react-router";
import { LinkingAccount } from "~/components/dashboard/settings/linking-account/linking-account";
import { TransferOwnership } from "~/components/dashboard/settings/ownership/transfer-ownership";
import { DeleteAccount } from "~/components/dashboard/settings/profile/delete-account";
import { ProfileForm } from "~/components/dashboard/settings/profile/profile-form";
import { Bento, type TileSpan } from "~/components/shared/layout";
import { PageContainer } from "~/components/shared/page-header";
import { pageTitle } from "~/lib/head";
import { api } from "~/utils/api";

export const Route = createFileRoute("/dashboard/settings/profile")({
	loader: async ({ context }) => {
		await Promise.all([
			context.trpc.settings.isCloud.prefetch(),
			context.trpc.user.get.prefetch(),
		]);
	},
	head: ({ matches }) => pageTitle(matches, "Profile"),
	component: Page,
});

function Page() {
	const { data: isCloud } = api.settings.isCloud.useQuery();
	const { data: user } = api.user.get.useQuery();

	const sections = [
		isCloud && "linking",
		user?.isInstanceOwner && "ownership",
		"delete",
	].filter(Boolean);
	// An odd tile out would sit alone at half width; the last one takes the row.
	const spanOf = (key: string): TileSpan =>
		sections.length % 2 === 1 && sections[sections.length - 1] === key ? 12 : 6;

	return (
		<PageContainer className="gap-8">
			<ProfileForm />
			<Bento>
				{isCloud && <LinkingAccount span={spanOf("linking")} />}
				{user?.isInstanceOwner && (
					<TransferOwnership span={spanOf("ownership")} />
				)}
				<DeleteAccount span={spanOf("delete")} />
			</Bento>
		</PageContainer>
	);
}
