import { Link, useLocation } from "@tanstack/react-router";
import { CreditCard, FileText } from "lucide-react";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { cn } from "~/lib/utils";
import { ShowInvoices } from "./show-invoices";

const navigationItems = [
	{
		name: "Subscription",
		href: "/dashboard/settings/billing",
		icon: CreditCard,
	},
	{
		name: "Invoices",
		href: "/dashboard/settings/invoices",
		icon: FileText,
	},
] as const;

export const ShowBillingInvoices = () => {
	const { pathname } = useLocation();

	return (
		<PageContainer>
			<PageHeader
				title="Billing"
				description="Your subscription, server quota and invoices."
			/>
			<nav className="flex gap-2 border-b">
				{navigationItems.map((item) => {
					const Icon = item.icon;
					const isActive = pathname === item.href;
					return (
						<Link
							key={item.name}
							to={item.href}
							className={cn(
								"flex items-center gap-2 border-b-2 px-4 py-2 text-sm font-medium transition-colors",
								isActive
									? "border-primary text-primary"
									: "border-transparent text-muted-foreground hover:border-muted hover:text-primary",
							)}
						>
							<Icon className="h-4 w-4" />
							{item.name}
						</Link>
					);
				})}
			</nav>
			<ShowInvoices />
		</PageContainer>
	);
};
