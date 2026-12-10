import { Link } from "@tanstack/react-router";
import { ChevronDown } from "lucide-react";
import { Fragment } from "react";
import { HeaderSlot } from "~/components/layouts/header-slot";
import {
	Breadcrumb,
	BreadcrumbItem,
	BreadcrumbLink,
	BreadcrumbList,
	BreadcrumbPage,
	BreadcrumbSeparator,
} from "~/components/ui/breadcrumb";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";

interface BreadcrumbEntry {
	name: string;
	href?: string;
	dropdownItems?: {
		name: string;
		href: string;
	}[];
}

interface Props {
	list: BreadcrumbEntry[];
}

export const BreadcrumbSidebar = ({ list }: Props) => {
	return (
		<HeaderSlot>
			<Breadcrumb className="min-w-0">
				<BreadcrumbList className="flex-nowrap text-[13px]">
					{list.map((item, index) => (
						<Fragment key={`${item.name}-${index}`}>
							<BreadcrumbItem className="block">
								{item.dropdownItems && item.dropdownItems.length > 0 ? (
									<DropdownMenu>
										<DropdownMenuTrigger className="flex items-center gap-1 hover:text-foreground transition-colors outline-hidden">
											{item.name}
											<ChevronDown className="h-4 w-4 opacity-50" />
										</DropdownMenuTrigger>
										<DropdownMenuContent align="start">
											{item.dropdownItems.map((subItem) => (
												<DropdownMenuItem key={subItem.href} asChild>
													<Link to={subItem.href}>{subItem.name}</Link>
												</DropdownMenuItem>
											))}
										</DropdownMenuContent>
									</DropdownMenu>
								) : (
									<BreadcrumbLink href={item?.href} asChild={!!item?.href}>
										{item.href ? (
											<Link to={item?.href}>{item?.name}</Link>
										) : (
											<BreadcrumbPage>{item?.name}</BreadcrumbPage>
										)}
									</BreadcrumbLink>
								)}
							</BreadcrumbItem>
							{index + 1 < list.length && (
								<BreadcrumbSeparator className="block" />
							)}
						</Fragment>
					))}
				</BreadcrumbList>
			</Breadcrumb>
		</HeaderSlot>
	);
};
