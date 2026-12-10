import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { CheckIcon, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import {
	calculatePriceHobby,
	calculatePriceStartup,
	STARTUP_SERVERS_INCLUDED,
} from "~/components/dashboard/settings/billing/show-billing";
import { resetPostHog } from "~/components/shared/analytics";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { authClient } from "~/lib/auth-client";
import { api } from "~/utils/api";
import { OtherOrganizations } from "./other-organizations";
import { ScreenHeading } from "./screen-heading";
import { trackOnboarding } from "./track";

// Loaded on demand: importing @stripe/stripe-js at module scope fetches
// js.stripe.com on every page that imports this file, self-hosted installs included.
const getStripe = async () => {
	const key = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;
	if (!key) return null;
	const { loadStripe } = await import("@stripe/stripe-js");
	return loadStripe(key);
};

type Tier = "hobby" | "startup";

const CONNECT_PLANS: {
	tier: Tier;
	name: string;
	description: string;
	features: string[];
	recommended?: boolean;
}[] = [
	{
		tier: "hobby",
		name: "Hobby",
		description: "For individual developers",
		features: [
			"Setup 1 server",
			"Unlimited apps & databases",
			"2 environments",
			"Community support",
		],
	},
	{
		tier: "startup",
		name: "Startup",
		description: "For small to mid-size teams",
		recommended: true,
		features: [
			`Setup up to ${STARTUP_SERVERS_INCLUDED} servers`,
			"Unlimited users & environments",
			"Basic RBAC + 2FA",
			"Email & chat support",
		],
	},
];

const ENTERPRISE_FEATURES = [
	"SSO (OIDC and SAML)",
	"SCIM",
	"Audit logs",
	"Custom roles",
	"Unlimited servers",
	"MSA and SLA",
	"White labeling",
	"Priority support",
];

const CUSTOMER_LOGOS = [
	{ name: "iFood", src: "/customers/ifood.webp" },
	{ name: "Bandwidth", src: "/customers/bandwidth.webp" },
	{ name: "VNG", src: "/customers/vng.webp" },
	{ name: "Group-IB", src: "/customers/groupib.webp" },
];

export const PlanScreen = () => {
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const { data: status } = api.project.onboardingStatus.useQuery();
	const canManageBilling = status?.canManageBilling === true;

	const [isAnnual, setIsAnnual] = useState(false);
	const [loading, setLoading] = useState<string | null>(null);

	const { data: products } = api.stripe.getProducts.useQuery(undefined, {
		enabled: canManageBilling,
	});
	const { mutateAsync: createCheckoutSession } =
		api.stripe.createCheckoutSession.useMutation();

	const handleConnectCheckout = async (tier: Tier) => {
		const productId =
			tier === "hobby" ? products?.hobbyProductId : products?.startupProductId;
		if (!productId) return;
		trackOnboarding("plan_chosen", {
			plan: tier,
			source: "onboarding",
			interval: isAnnual ? "year" : "month",
		});
		setLoading(tier);
		try {
			const stripe = await getStripe();
			const session = await createCheckoutSession({
				tier,
				productId,
				serverQuantity: tier === "startup" ? STARTUP_SERVERS_INCLUDED : 1,
				isAnnual,
				fromOnboarding: true,
			});
			await stripe?.redirectToCheckout({ sessionId: session.sessionId });
		} catch {
			toast.error("Error starting checkout");
			setLoading(null);
		}
	};

	const signOut = async () => {
		await authClient.signOut();
		resetPostHog();
		queryClient.clear();
		await navigate({ to: "/" });
	};

	const signOutLink = (
		<button
			type="button"
			onClick={signOut}
			className="w-fit text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground"
		>
			Sign out
		</button>
	);

	if (status && !canManageBilling) {
		return (
			<section className="flex flex-col gap-10">
				<ScreenHeading eyebrow="Billing" title="This organization has no plan.">
					Ask the owner or an admin to choose a plan in Settings → Billing.
				</ScreenHeading>
				<OtherOrganizations />
				{signOutLink}
			</section>
		);
	}

	return (
		<section className="flex flex-col gap-8">
			<ScreenHeading
				eyebrow="Get started"
				title="Where should your apps run?"
			/>

			<div className="flex flex-col gap-6 rounded-2xl border p-6">
				<div className="flex flex-wrap items-center justify-between gap-4">
					<span className="font-medium">Plan</span>
					<div className="flex rounded-lg border p-1">
						<Button
							size="sm"
							variant={isAnnual ? "ghost" : "secondary"}
							onClick={() => setIsAnnual(false)}
						>
							Monthly
						</Button>
						<Button
							size="sm"
							variant={isAnnual ? "secondary" : "ghost"}
							onClick={() => setIsAnnual(true)}
						>
							Yearly (20% off)
						</Button>
					</div>
				</div>
				<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
					{CONNECT_PLANS.map((plan) => {
						const price =
							plan.tier === "hobby"
								? calculatePriceHobby(1, isAnnual)
								: calculatePriceStartup(STARTUP_SERVERS_INCLUDED, isAnnual);
						const productId =
							plan.tier === "hobby"
								? products?.hobbyProductId
								: products?.startupProductId;
						return (
							<div
								key={plan.tier}
								className="flex flex-col justify-between gap-6 rounded-2xl border p-6"
							>
								<div className="flex flex-col gap-1">
									<div className="flex items-center gap-2">
										<span className="font-medium">{plan.name}</span>
										{plan.recommended && (
											<span className="rounded-full bg-emerald-600 px-2.5 py-0.5 text-xs font-semibold text-white">
												Recommended
											</span>
										)}
									</div>
									<span className="text-sm text-muted-foreground">
										{plan.description}
									</span>
									<span className="mt-3 text-3xl font-semibold tabular-nums">
										${price.toFixed(2)}
										<span className="text-sm font-normal text-muted-foreground">
											{isAnnual ? " /yr" : " /mo"}
										</span>
									</span>
									<ul className="mt-3 flex flex-col gap-1.5">
										{plan.features.map((feature) => (
											<li
												key={feature}
												className="flex items-center gap-2 text-sm text-muted-foreground"
											>
												<CheckIcon className="size-3.5 shrink-0" />
												{feature}
											</li>
										))}
									</ul>
								</div>
								<Button
									isLoading={loading === plan.tier}
									disabled={loading !== null || !productId}
									onClick={() => handleConnectCheckout(plan.tier)}
								>
									Subscribe
								</Button>
							</div>
						);
					})}
				</div>
			</div>

			<div className="flex flex-wrap items-center justify-center gap-x-8 gap-y-3">
				<span className="text-sm text-muted-foreground">Used by teams at</span>
				{CUSTOMER_LOGOS.map((logo) => (
					<img
						key={logo.name}
						src={logo.src}
						alt={logo.name}
						className="h-6 w-auto opacity-70 invert dark:invert-0"
					/>
				))}
			</div>

			<div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border p-5">
				<div className="flex items-start gap-4">
					<span className="flex size-10 shrink-0 items-center justify-center rounded-lg border bg-background">
						<ShieldCheck className="size-5" />
					</span>
					<div className="flex flex-col gap-2">
						<div className="flex items-center gap-2">
							<span className="font-semibold">Enterprise</span>
							<Badge variant="outline">Cloud or self-hosted</Badge>
						</div>
						<span className="text-sm text-muted-foreground">
							For teams that need security reviews, compliance and a contract.
						</span>
						<div className="flex flex-wrap gap-1.5">
							{ENTERPRISE_FEATURES.map((feature) => (
								<Badge key={feature} variant="secondary">
									{feature}
								</Badge>
							))}
						</div>
					</div>
				</div>
				<Button variant="outline" asChild>
					<a
						href="https://dokploy.com/contact"
						target="_blank"
						rel="noreferrer"
					>
						Contact sales
					</a>
				</Button>
			</div>

			<p className="-mt-4 text-sm text-muted-foreground">
				Agency or certified partner?{" "}
				<a
					href="https://dokploy.com/contact"
					target="_blank"
					rel="noreferrer"
					className="font-medium text-foreground underline underline-offset-4"
				>
					Contact the partner team
				</a>
			</p>

			<OtherOrganizations />
			{signOutLink}
		</section>
	);
};
