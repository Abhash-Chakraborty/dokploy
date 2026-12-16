import { Lock } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "~/lib/utils";

export const READ_ONLY_SERVICE = "You can view this service but not change it";

/** One line saying why the controls below can't be used. */
export const ReadOnlyNote = ({
	children = READ_ONLY_SERVICE,
	className,
}: {
	children?: ReactNode;
	className?: string;
}) => (
	<p
		className={cn(
			"flex items-center gap-1.5 text-xs text-muted-foreground",
			className,
		)}
	>
		<Lock className="size-3.5 shrink-0" />
		{children}
	</p>
);

/**
 * Disables every input and button inside without changing the layout: a
 * disabled fieldset reaches all its descendants, and `contents` drops its box.
 */
export const ReadOnlyFieldset = ({
	readOnly,
	children,
}: {
	readOnly: boolean;
	children: ReactNode;
}) => (
	<fieldset disabled={readOnly} className="contents">
		{children}
	</fieldset>
);

/** A form whose fields and buttons are all disabled when read-only. */
export const ReadOnlyForm = ({
	readOnly,
	...props
}: ComponentProps<"form"> & { readOnly: boolean }) => (
	<fieldset disabled={readOnly} className="contents">
		<form {...props} />
	</fieldset>
);
