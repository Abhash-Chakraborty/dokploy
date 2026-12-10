import {
	createFileRoute,
	Link,
	redirect,
	useNavigate,
} from "@tanstack/react-router";
import { toast } from "sonner";
import {
	AuthHeading,
	OnboardingLayout,
} from "~/components/layouts/onboarding-layout";
import { AlertBlock } from "~/components/shared/alert-block";
import { DialogAction } from "~/components/shared/dialog-action";
import { ViewAllDialog } from "~/components/shared/view-all-dialog";
import { Button } from "~/components/ui/button";
import { api } from "~/utils/api";

export const Route = createFileRoute("/ownership-transfer")({
	beforeLoad: async ({ context }) => {
		const isCloud = await context.trpc.settings.isCloud.fetch();
		const session = isCloud
			? null
			: await context.trpc.user.session.fetch().catch(() => null);
		if (isCloud || !session) {
			throw redirect({ to: "/" });
		}
	},
	loader: async ({ context }) => {
		await context.trpc.whitelabeling.getPublic.prefetch();
	},
	component: OwnershipTransferPage,
});

function OwnershipTransferPage() {
	return (
		<OnboardingLayout>
			<OwnershipTransfer />
		</OnboardingLayout>
	);
}

function OwnershipTransfer() {
	const navigate = useNavigate();
	const utils = api.useUtils();
	const { data: transfer, isLoading } =
		api.ownershipTransfer.incoming.useQuery();
	const { mutateAsync: acceptTransfer, isPending: isAccepting } =
		api.ownershipTransfer.accept.useMutation();
	const { mutateAsync: declineTransfer, isPending: isDeclining } =
		api.ownershipTransfer.decline.useMutation();

	return (
		<>
			<AuthHeading title="Ownership transfer" />
			{isLoading ? (
				<p className="text-[13px] text-muted-foreground">
					Loading the ownership transfer…
				</p>
			) : !transfer ? (
				<>
					<AlertBlock type="info">
						You don't have a pending ownership transfer.
					</AlertBlock>
					<Button asChild className="w-full">
						<Link to="/dashboard/home">Go to the dashboard</Link>
					</Button>
				</>
			) : (
				<>
					<div className="flex flex-col gap-2 text-[13px] text-muted-foreground">
						<p>
							<strong className="break-words font-medium text-foreground">
								{transfer.fromUser.email}
							</strong>{" "}
							wants to make you the owner of this Dokploy instance
							{transfer.organizations.length === 0
								? "."
								: transfer.organizations.length === 1
									? " and its organization. They will stay in it as a member."
									: ` and all ${transfer.organizations.length} of its organizations. They will stay in them as a member.`}{" "}
							<ViewAllDialog
								items={transfer.organizations.map((org) => ({
									id: org.id,
									label: org.name,
								}))}
								title="Organizations to transfer"
								noun={{ one: "organization", other: "organizations" }}
							/>
						</p>
						<p>Expires on {new Date(transfer.expiresAt).toLocaleString()}.</p>
					</div>
					<div className="flex flex-wrap gap-2">
						<DialogAction
							title="Accept the ownership transfer?"
							description="You will become the owner of this instance and of every organization listed."
							type="default"
							onClick={async () => {
								await acceptTransfer()
									.then(async () => {
										toast.success("You are now the owner of this instance");
										await utils.invalidate();
										navigate({ to: "/dashboard/home" });
									})
									.catch((err) => {
										toast.error(
											err?.message || "Error accepting ownership transfer",
										);
									});
							}}
						>
							<Button isLoading={isAccepting}>Accept ownership</Button>
						</DialogAction>
						<DialogAction
							title="Decline the ownership transfer?"
							description="The current owner will keep ownership of the instance."
							type="destructive"
							onClick={async () => {
								await declineTransfer()
									.then(async () => {
										toast.success("Ownership transfer declined");
										await utils.ownershipTransfer.invalidate();
										navigate({ to: "/dashboard/home" });
									})
									.catch((err) => {
										toast.error(
											err?.message || "Error declining ownership transfer",
										);
									});
							}}
						>
							<Button variant="outline" isLoading={isDeclining}>
								Decline
							</Button>
						</DialogAction>
					</div>
				</>
			)}
		</>
	);
}
