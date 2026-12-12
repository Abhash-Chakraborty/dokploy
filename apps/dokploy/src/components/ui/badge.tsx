import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import type * as React from "react";

import { cn } from "~/lib/utils";

// Tinted, not solid: a translucent gradient with a lighter top edge and a
// darker bottom edge, so the label reads as a raised chip on any surface.
const TINT =
	"h-5 gap-1 rounded-md border bg-linear-to-b px-2 py-0 text-xs leading-none font-medium select-none whitespace-nowrap backdrop-blur-[2px] shadow-[inset_0_1px_0_rgb(255_255_255/0.45),inset_0_-1px_0_rgb(0_0_0/0.06),0_1px_2px_rgb(0_0_0/0.05)] dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.09),inset_0_-1px_0_rgb(0_0_0/0.3),0_1px_2px_rgb(0_0_0/0.2)]";

const badgeVariants = cva(
	"group/badge inline-flex w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-full border border-transparent px-2 py-0.5 text-xs font-medium whitespace-nowrap transition-all focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&>svg:not(.cursor-pointer)]:pointer-events-none [&>svg]:size-3!",
	{
		variants: {
			variant: {
				default:
					"bg-secondary text-secondary-foreground [a]:hover:bg-secondary/80",
				secondary:
					"bg-secondary text-secondary-foreground [a]:hover:bg-secondary/80",
				destructive:
					"bg-destructive/10 text-destructive focus-visible:ring-destructive/20 dark:bg-destructive/20 dark:focus-visible:ring-destructive/40 [a]:hover:bg-destructive/20",
				outline:
					"border-border text-muted-foreground [a]:hover:bg-muted [a]:hover:text-foreground",
				ghost:
					"hover:bg-muted hover:text-muted-foreground dark:hover:bg-muted/50",
				link: "text-primary underline-offset-4 hover:underline",
				red: `${TINT} border-red-500/30 from-red-500/20 to-red-500/[0.07] text-red-700 dark:border-red-400/25 dark:from-red-400/20 dark:to-red-400/[0.06] dark:text-red-300`,
				yellow: `${TINT} border-yellow-500/35 from-yellow-400/25 to-yellow-400/[0.08] text-yellow-800 dark:border-yellow-400/25 dark:from-yellow-400/20 dark:to-yellow-400/[0.06] dark:text-yellow-200`,
				orange: `${TINT} border-orange-500/30 from-orange-500/20 to-orange-500/[0.07] text-orange-700 dark:border-orange-400/25 dark:from-orange-400/20 dark:to-orange-400/[0.06] dark:text-orange-300`,
				green: `${TINT} border-emerald-500/30 from-emerald-500/20 to-emerald-500/[0.07] text-emerald-700 dark:border-emerald-400/25 dark:from-emerald-400/20 dark:to-emerald-400/[0.06] dark:text-emerald-300`,
				blue: `${TINT} border-blue-500/30 from-blue-500/20 to-blue-500/[0.07] text-blue-700 dark:border-blue-400/25 dark:from-blue-400/20 dark:to-blue-400/[0.06] dark:text-blue-300`,
				blank: `${TINT} border-black/10 from-black/[0.07] to-black/[0.03] text-foreground dark:border-white/12 dark:from-white/12 dark:to-white/[0.04]`,
			},
		},
		defaultVariants: {
			variant: "default",
		},
	},
);

function Badge({
	className,
	variant = "default",
	asChild = false,
	...props
}: React.ComponentProps<"span"> &
	VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
	const Comp = asChild ? Slot.Root : "span";

	return (
		<Comp
			data-slot="badge"
			data-variant={variant}
			className={cn(badgeVariants({ variant }), className)}
			{...props}
		/>
	);
}

export { Badge, badgeVariants };
