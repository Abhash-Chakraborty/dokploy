import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, useMemo } from "react";
import { DocsLinks } from "~/components/abhash/docs-links";
import { GithubHub } from "~/components/abhash/github/github-hub";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/repositories")({
	validateSearch: (
		search: Record<string, unknown>,
	): { deploy?: string; branch?: string } => ({
		deploy: typeof search.deploy === "string" ? search.deploy : undefined,
		branch: typeof search.branch === "string" ? search.branch : undefined,
	}),
	head: ({ matches }) => pageTitle(matches, "Repositories"),
	component: Page,
});

function Page() {
	const { deploy, branch } = Route.useSearch();
	const navigate = useNavigate({ from: Route.fullPath });
	const request = useMemo(
		() => (deploy ? { repo: deploy, branch } : undefined),
		[deploy, branch],
	);
	const clearRequest = useCallback(
		() => navigate({ search: {}, replace: true }),
		[navigate],
	);
	return (
		<PageContainer>
			<PageHeader
				title="Repositories"
				description="Every repository from your connected git providers, across accounts and organizations. Deploy one in two clicks."
				actions={<DocsLinks guide="ci-cd" />}
			/>
			<GithubHub request={request} onRequestDone={clearRequest} />
		</PageContainer>
	);
}
