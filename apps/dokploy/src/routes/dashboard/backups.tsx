import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { DatabaseBackup } from "lucide-react";
import { BackupHealth } from "~/components/abhash/backups/backup-health";
import { BackupStorage } from "~/components/abhash/backups/backup-storage";
import { BackupJobs } from "~/components/dashboard/backups/backup-jobs";
import { NewBackupMenu } from "~/components/dashboard/backups/new-backup-menu";
import { ShowBackups } from "~/components/dashboard/database/backups/show-backups";
import { HandleDestinations } from "~/components/dashboard/settings/destination/handle-destinations";
import { ShowDestinations } from "~/components/dashboard/settings/destination/show-destinations";
import { EmptyState, Section } from "~/components/shared/layout";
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
		if (!member || member.role === "member") {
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
	const { data: destinations } = api.destination.all.useQuery();
	const { data: permissions } = api.user.getPermissions.useQuery();
	const tab: Tab = TABS.includes(requested as Tab)
		? (requested as Tab)
		: "jobs";

	const setTab = (next: string) =>
		navigate({ search: { tab: next }, replace: true });

	const failing = jobs?.filter((job) => job.lastRun?.status === "error").length;
	const neverRan = jobs?.filter((job) => !job.lastRun).length;
	const paused = jobs?.filter((job) => !job.enabled).length;
	const needsStorage = destinations?.length === 0 && jobs?.length === 0;
	const summary = jobs
		? jobs.length === 0
			? "Nothing is backed up yet."
			: [
					`${jobs.length} ${jobs.length === 1 ? "job" : "jobs"}`,
					failing ? `${failing} failing` : "none failing",
					neverRan ? `${neverRan} never ran` : null,
					paused ? `${paused} paused` : null,
				]
					.filter(Boolean)
					.join(" · ")
		: "Everything that is backed up, in one place.";
	const addStorage = permissions?.destination.create ? (
		<HandleDestinations label="Add S3 destination" />
	) : undefined;

	return (
		<PageContainer>
			<PageHeader
				title="Backups"
				description={summary}
				actions={
					needsStorage ? undefined : (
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
					)
				}
			/>
			<Tabs value={tab} onValueChange={setTab}>
				<TabsList>
					<TabsTrigger value="jobs">Jobs</TabsTrigger>
					<TabsTrigger value="storage">Storage</TabsTrigger>
					<TabsTrigger value="snapshots">Snapshots and drills</TabsTrigger>
				</TabsList>
				<TabsContent value="jobs" className="flex flex-col gap-8">
					{needsStorage ? (
						<EmptyState
							icon={DatabaseBackup}
							title="Set up backups"
							description="Backups upload to an S3 bucket. Add one, then choose a database, a volume or Dokploy itself to back up."
							action={addStorage}
							className="rounded-xl border border-border/70 bg-card/40 px-4 py-4"
						/>
					) : (
						<BackupJobs />
					)}
					{!needsStorage && (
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
					)}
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
