import {
	TabsIndicator,
	TabsList as TabsListPart,
	TabsPanel,
	Tabs as TabsRoot,
	TabsTab,
} from "@ui-sdk/react/tabs";
import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";

import { cn } from "~/lib/utils";

type TabsRootProps = React.ComponentProps<typeof TabsRoot>;

function Tabs({
	className,
	orientation = "horizontal",
	onValueChange,
	value,
	defaultValue,
	...props
}: Omit<TabsRootProps, "onValueChange" | "value" | "defaultValue"> & {
	value?: string;
	defaultValue?: string;
	onValueChange?: (value: string) => void;
}) {
	return (
		<TabsRoot
			orientation={orientation}
			value={value}
			defaultValue={defaultValue}
			onValueChange={
				onValueChange
					? (next: unknown) => onValueChange(next == null ? "" : String(next))
					: undefined
			}
			className={cn(
				"group/tabs flex gap-2 data-[orientation=horizontal]:flex-col",
				className,
			)}
			{...props}
		/>
	);
}

// Underlined lists scroll sideways when the tabs don't fit, never up and down.
// overflow-x: auto on its own turns overflow-y into auto as well, so a list
// shorter than its triggers became a small vertical scroller that caught the
// mouse wheel and clipped the labels. With overflow-y hidden the wheel reaches
// the page.
const underlineList =
	"justify-start gap-3 max-w-full overflow-x-auto overflow-y-hidden overscroll-x-contain no-scrollbar rounded-none border-b border-border bg-transparent p-0 group-data-[orientation=horizontal]/tabs:w-full";

// Underlined tabs are the default; "segmented" keeps the pill look for small
// in-form toggles where an underline would read as page navigation.
const tabsListVariants = cva(
	"group/tabs-list relative inline-flex w-fit items-center text-muted-foreground group-data-[orientation=vertical]/tabs:h-fit group-data-[orientation=vertical]/tabs:flex-col",
	{
		variants: {
			variant: {
				default: underlineList,
				line: underlineList,
				segmented:
					"isolate h-8 justify-center gap-0.5 rounded-md bg-muted p-0.5",
			},
		},
		defaultVariants: {
			variant: "default",
		},
	},
);

// The indicator slides between tabs: an underline for the default list, a raised pill for segmented.
const indicatorClass = cn(
	"pointer-events-none absolute left-(--active-tab-left) w-(--active-tab-width) opacity-0 data-visible:opacity-100",
	"transition-[left,width] duration-200 ease-[cubic-bezier(0.34,1.3,0.64,1)] motion-reduce:transition-none",
	"group-data-[variant=default]/tabs-list:bottom-0 group-data-[variant=default]/tabs-list:h-0.5 group-data-[variant=default]/tabs-list:bg-foreground",
	"group-data-[variant=line]/tabs-list:bottom-0 group-data-[variant=line]/tabs-list:h-0.5 group-data-[variant=line]/tabs-list:bg-foreground",
	"group-data-[variant=segmented]/tabs-list:-z-10 group-data-[variant=segmented]/tabs-list:top-(--active-tab-top) group-data-[variant=segmented]/tabs-list:h-(--active-tab-height) group-data-[variant=segmented]/tabs-list:rounded-md group-data-[variant=segmented]/tabs-list:bg-background group-data-[variant=segmented]/tabs-list:shadow-sm",
	"group-data-[orientation=vertical]/tabs:hidden",
);

function TabsList({
	className,
	variant = "default",
	children,
	...props
}: Omit<React.ComponentProps<typeof TabsListPart>, "children"> &
	VariantProps<typeof tabsListVariants> & { children?: React.ReactNode }) {
	return (
		<TabsListPart
			data-variant={variant}
			className={cn(tabsListVariants({ variant }), className)}
			{...props}
		>
			{children}
			<TabsIndicator className={indicatorClass} />
		</TabsListPart>
	);
}

function TabsTrigger({
	className,
	...props
}: React.ComponentProps<typeof TabsTab>) {
	return (
		<TabsTab
			className={cn(
				"relative inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-sm text-[13px] font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-disabled:pointer-events-none data-disabled:opacity-50 data-selected:text-foreground group-data-[orientation=vertical]/tabs:w-full group-data-[orientation=vertical]/tabs:justify-start [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
				// Underlined lists clip their overflow, so the focus ring sits inside the trigger.
				"group-data-[variant=default]/tabs-list:px-1 group-data-[variant=default]/tabs-list:py-2.5 group-data-[variant=default]/tabs-list:focus-visible:ring-inset",
				"group-data-[variant=line]/tabs-list:px-1 group-data-[variant=line]/tabs-list:py-2.5 group-data-[variant=line]/tabs-list:focus-visible:ring-inset",
				"group-data-[variant=segmented]/tabs-list:h-full group-data-[variant=segmented]/tabs-list:flex-1 group-data-[variant=segmented]/tabs-list:rounded-md group-data-[variant=segmented]/tabs-list:px-3",
				className,
			)}
			{...props}
		/>
	);
}

function TabsContent({
	className,
	forceMount,
	keepMounted,
	...props
}: React.ComponentProps<typeof TabsPanel> & { forceMount?: boolean }) {
	return (
		<TabsPanel
			keepMounted={keepMounted ?? forceMount}
			className={cn("t-tab-enter mt-4 flex-1 text-sm outline-none", className)}
			{...props}
		/>
	);
}

export { Tabs, TabsContent, TabsList, TabsTrigger, tabsListVariants };
