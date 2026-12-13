import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { DashboardLayout } from "~/components/layouts/dashboard-layout";
import { DashboardPending } from "~/components/shared/route-pending";

export const Route = createFileRoute("/dashboard")({
	ssr: false,
	beforeLoad: async ({ context }) => {
		const session = await context.trpc.user.session
			.ensureData()
			.catch(() => null);
		if (!session) {
			throw redirect({ to: "/" });
		}
		const twoFactor = await context.trpc.access.twoFactor.status
			.fetch()
			.catch(() => null);
		if (twoFactor?.mustSetUp) {
			throw redirect({ to: "/two-factor-setup" });
		}
	},
	// What DashboardLayout renders on first paint (menu, breadcrumb, org switcher, banners).
	loader: async ({ context: { trpc } }) => {
		await Promise.allSettled([
			trpc.user.get.ensureData(),
			trpc.user.getPermissions.ensureData(),
			trpc.user.haveRootAccess.ensureData(),
			trpc.settings.isCloud.ensureData(),
			trpc.settings.getDokployVersion.ensureData(),
			trpc.whitelabeling.get.ensureData(),
			trpc.organization.active.ensureData(),
			trpc.organization.all.ensureData(),
			trpc.server.getServerTime.ensureData(),
		]);
	},
	pendingComponent: DashboardPending,
	component: DashboardRoute,
});

function DashboardRoute() {
	return (
		<DashboardLayout>
			<Outlet />
		</DashboardLayout>
	);
}
