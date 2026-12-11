import { Checkbox } from "~/components/ui/checkbox";

/** The "build from scratch this once" choice in deploy and rebuild dialogs. */
export const NoCacheOption = ({
	id,
	checked,
	onCheckedChange,
}: {
	id: string;
	checked: boolean;
	onCheckedChange: (checked: boolean) => void;
}) => (
	<label
		htmlFor={id}
		className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border/60 px-3 py-2.5"
	>
		<Checkbox
			id={id}
			checked={checked}
			onCheckedChange={(value) => onCheckedChange(value === true)}
			className="mt-0.5"
		/>
		<span className="flex flex-col gap-0.5">
			<span className="text-sm font-medium">Without build cache</span>
			<span className="text-[13px] text-muted-foreground">
				Builds every layer from scratch, this once. Slower; use it when a cached
				step went stale.
			</span>
		</span>
	</label>
);
