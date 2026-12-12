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
