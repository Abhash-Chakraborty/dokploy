/** What the GitHub App asks for when it is created from the manifest. */
export const GITHUB_APP_PERMISSIONS = {
	// Write lets Dokploy open pull requests that move hard-coded keys out of code.
	contents: "write",
	metadata: "read",
	emails: "read",
	pull_requests: "write",
	// Repository self-hosted runners: GitHub files these under Administration.
	administration: "write",
	statuses: "write",
	secrets: "write",
	actions: "write",
	// GitHub refuses changes under .github/workflows without it, even with contents: write.
	workflows: "write",
} as const;

export const GITHUB_APP_EVENTS = ["pull_request", "push", "workflow_job"];

/** The grants CI runners, Actions secrets and commit statuses need. */
export const CI_GRANTS = [
	{
		permission: "administration",
		access: "write",
		label: "Administration",
		why: "Register a one-off runner for each job",
	},
	{
		permission: "actions",
		access: "write",
		label: "Actions",
		why: "Read job logs, tell forks apart and re-run failed jobs",
	},
	{
		permission: "secrets",
		access: "write",
		label: "Secrets",
		why: "Copy Vault secrets into Actions secrets",
	},
	{
		permission: "statuses",
		access: "write",
		label: "Commit statuses",
		why: "Show deploy results on commits",
	},
	{
		permission: "workflows",
		access: "write",
		label: "Workflows",
		why: "Open the pull request that moves jobs to Dokploy runners",
	},
] as const;

export const CI_EVENT = "workflow_job";

const rank = (access?: string) =>
	access === "write" || access === "admin" ? 2 : access === "read" ? 1 : 0;

/** The CI grants an installation hasn't approved yet. */
export const missingCiGrants = (granted: {
	permissions: Record<string, string>;
	events: string[];
}): { permissions: string[]; event: boolean } => ({
	permissions: CI_GRANTS.filter(
		(g) => rank(granted.permissions[g.permission]) < rank(g.access),
	).map((g) => g.permission),
	event: !granted.events.includes(CI_EVENT),
});

/** The grant "Open a pull request" needs to move a hard-coded key out of a repo. */
export const SECRET_PR_GRANTS = [
	{
		permission: "contents",
		access: "write",
		label: "Contents",
		why: "Push a branch that reads hard-coded keys from the environment",
	},
	{
		permission: "pull_requests",
		access: "write",
		label: "Pull requests",
		why: "Open the pull request for you to review",
	},
] as const;

/** The pull request grants an installation hasn't approved yet. */
export const missingSecretPrGrants = (granted: {
	permissions: Record<string, string>;
}): string[] =>
	SECRET_PR_GRANTS.filter(
		(g) => rank(granted.permissions[g.permission]) < rank(g.access),
	).map((g) => g.permission);

/** What "Move to Dokploy runners" needs to open its pull request. */
export const MOVE_GRANTS = [
	{
		permission: "contents",
		access: "write",
		label: "Contents",
		why: "Push the branch that changes runs-on",
	},
	{
		permission: "workflows",
		access: "write",
		label: "Workflows",
		why: "Change files under .github/workflows",
	},
	{
		permission: "pull_requests",
		access: "write",
		label: "Pull requests",
		why: "Open the pull request for you to review",
	},
] as const;

export const missingMoveGrants = (granted: {
	permissions: Record<string, string>;
}): string[] =>
	MOVE_GRANTS.filter(
		(g) => rank(granted.permissions[g.permission]) < rank(g.access),
	).map((g) => g.permission);

export type GithubAccountRef = { login: string; type: string };

export type AppSettingsLinks = {
	/** The app's own page, where an owner edits its permissions. */
	permissions: string | null;
	/** Where the installation's owner approves the new permissions. */
	installation: string | null;
};

const settingsPath = (account: GithubAccountRef) =>
	account.type === "Organization"
		? `/organizations/${encodeURIComponent(account.login)}/settings`
		: "/settings";

/**
 * Direct links for raising an app's permissions. GitHub has no API for it:
 * the app's owner edits the permissions, then each installation approves.
 */
export const appSettingsLinks = (input: {
	githubUrl: string | null;
	/** The app's html_url, https://<host>/apps/<slug>. */
	appUrl: string | null;
	appOwner: GithubAccountRef | null;
	installation: (GithubAccountRef & { id: string | null }) | null;
}): AppSettingsLinks => {
	const base = (input.githubUrl || "https://github.com").replace(/\/+$/, "");
	const slug = input.appUrl
		? /\/apps\/([^/?#]+)/.exec(input.appUrl)?.[1]
		: undefined;
	return {
		permissions:
			slug && input.appOwner
				? `${base}${settingsPath(input.appOwner)}/apps/${slug}/permissions`
				: null,
		installation:
			input.installation?.id && /^\d+$/.test(input.installation.id)
				? `${base}${settingsPath(input.installation)}/installations/${input.installation.id}`
				: null,
	};
};
