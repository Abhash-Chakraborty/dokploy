import { createFileRoute } from "@tanstack/react-router";
import { DocsLinks } from "~/components/abhash/docs-links";
import { GithubHub } from "~/components/abhash/github/github-hub";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/repositories")({
	head: ({ matches }) => pageTitle(matches, "Repositories"),
	component: Page,
});

function Page() {
	return (
		<PageContainer>
			<PageHeader
				title="Repositories"
				description="Every repository from your connected git providers, across accounts and organizations. Deploy one in two clicks."
				actions={<DocsLinks guide="ci-cd" />}
			/>
			<GithubHub />
		</PageContainer>
	);
}
