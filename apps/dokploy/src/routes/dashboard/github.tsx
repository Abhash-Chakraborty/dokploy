import { createFileRoute } from "@tanstack/react-router";
import { GithubHub } from "~/components/abhash/github/github-hub";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/github")({
	head: ({ matches }) => pageTitle(matches, "GitHub"),
	component: Page,
});

function Page() {
	return (
		<PageContainer>
			<PageHeader
				title="GitHub"
				description="Every repository your GitHub App can read, across your accounts and organizations. Deploy one in two clicks."
			/>
			<GithubHub />
		</PageContainer>
	);
}
