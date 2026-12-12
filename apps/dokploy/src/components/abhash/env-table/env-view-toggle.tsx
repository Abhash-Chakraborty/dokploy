import { CodeIcon, TableIcon } from "lucide-react";
import { Tabs, TabsList, TabsTrigger } from "~/components/ui/tabs";
import type { EnvView } from "./use-env-reveal";

export const EnvViewToggle = ({
	view,
	onChange,
}: {
	view: EnvView;
	onChange: (view: EnvView) => void;
}) => (
	<Tabs
		value={view}
		onValueChange={(next) => onChange(next === "table" ? "table" : "raw")}
	>
		<TabsList variant="segmented" aria-label="Editor view">
			<TabsTrigger value="raw">
				<CodeIcon className="size-3.5" />
				Raw
			</TabsTrigger>
			<TabsTrigger value="table">
				<TableIcon className="size-3.5" />
				Table
			</TabsTrigger>
		</TabsList>
	</Tabs>
);
