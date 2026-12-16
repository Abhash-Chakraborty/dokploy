import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { BackupHealth } from "~/components/abhash/backups/backup-health";
import { BackupStorage } from "~/components/abhash/backups/backup-storage";
import { BackupJobs } from "~/components/dashboard/backups/backup-jobs";
import { NewBackupMenu } from "~/components/dashboard/backups/new-backup-menu";
import { ShowBackups } from "~/components/dashboard/database/backups/show-backups";
import { ShowDestinations } from "~/components/dashboard/settings/destination/show-destinations";
import { Bento, Section, StatTile } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { pageTitle } from "~/lib/head";
import { api } from "~/utils/api";

const TABS = ["jobs", "storage", "snapshots"] as const;
type Tab = (typeof TABS)[number];

export const Route = createFileRoute("/dashboard/backups")({
	validateSearch: (search: Record<string, unknown>): { tab?: string } => ({
		tab: typeof search.tab === "string" ? search.tab : undefined,
	}),
	beforeLoad: async ({ context }) => {
		const member = await context.trpc.user.get.ensureData().catch(() => null);
		// The routers behind this page are owner/admin-only, custom roles included.
		if (member?.role !== "owner" && member?.role !== "admin") {
			throw redirect({ to: "/" });
		}
	},
	loader: async ({ context }) => {
		await context.trpc.abhashBackups.jobs.prefetch();
	},
	head: ({ matches }) => pageTitle(matches, "Backups"),
	component: Page,
});

function Page() {
	const { tab: requested } = Route.useSearch();
	const navigate = useNavigate({ from: Route.fullPath });
	const { data: user } = api.user.get.useQuery();
	const { data: jobs } = api.abhashBackups.jobs.useQuery();
	const tab: Tab = TABS.includes(requested as Tab)
		? (requested as Tab)
		: "jobs";

	const setTab = (next: string) =>
		navigate({ search: { tab: next }, replace: true });

	const failing = jobs?.filter((job) => job.lastRun?.status === "error").length;
	const healthy = jobs?.filter(
		(job) =>
			job.lastRun &&
			job.lastRun.status !== "error" &&
			job.lastRun.status !== "running",
	).length;
	const neverRan = jobs?.filter((job) => !job.lastRun).length;
	const paused = jobs?.filter((job) => !job.enabled).length;
	const summary = jobs
		? jobs.length === 0
			? "Nothing is backed up yet."
			: `${jobs.length} ${jobs.length === 1 ? "job" : "jobs"}${failing ? ` · ${failing} failing` : " · all healthy"}`
		: "Everything that is backed up, in one place.";

	return (
		<PageContainer>
			<PageHeader
				title="Backups"
				description={summary}
				actions={
					<NewBackupMenu
						onDokploy={() => {
							setTab("jobs");
							requestAnimationFrame(() =>
								document
									.getElementById("dokploy-backups")
									?.scrollIntoView({ behavior: "smooth" }),
							);
						}}
					/>
				}
			/>
			<Tabs value={tab} onValueChange={setTab}>
				<TabsList>
					<TabsTrigger value="jobs">Jobs</TabsTrigger>
					<TabsTrigger value="storage">Storage</TabsTrigger>
					<TabsTrigger value="snapshots">Snapshots and drills</TabsTrigger>
				</TabsList>
				<TabsContent value="jobs" className="flex flex-col gap-8">
					<div className="flex flex-col gap-6">
						{jobs && jobs.length > 0 && (
							<Bento>
								<StatTile
									label="Jobs"
									value={jobs.length}
									hint={paused ? `${paused} paused` : "All active"}
								/>
								<StatTile label="Last run succeeded" value={healthy ?? 0} />
								<StatTile
									label="Failing"
									value={
										<span
											className={failing ? "text-status-failed" : undefined}
										>
											{failing ?? 0}
										</span>
									}
								/>
								<StatTile label="Never ran" value={neverRan ?? 0} />
							</Bento>
						)}
						<BackupJobs />
					</div>
					<Section
						id="dokploy-backups"
						title="Dokploy itself"
						description="The panel's own database and settings. Keep at least one schedule here so a broken host can be rebuilt."
					>
						{user?.userId && (
							<ShowBackups
								id={user.userId}
								databaseType="web-server"
								backupType="database"
								hideHeading
							/>
						)}
					</Section>
				</TabsContent>
				<TabsContent value="storage" className="flex flex-col gap-8">
					<BackupStorage />
					<ShowDestinations embedded />
				</TabsContent>
				<TabsContent value="snapshots">
					<BackupHealth embedded />
				</TabsContent>
			</Tabs>
		</PageContainer>
	);
}
