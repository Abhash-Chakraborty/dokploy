import { Layers, Lock } from "lucide-react";
import { useState } from "react";
import { ListSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "~/components/ui/dialog";
import { api, type RouterInputs } from "~/utils/api";

type ServiceType = RouterInputs["vault"]["preview"]["serviceType"];

const SOURCE_LABEL = {
	service: "Service",
	environment: "Environment",
	project: "Project",
	organization: "Organization",
	vault: "Vault",
	provider: "Provider",
} as const;

export const ResolvedPreview = ({
	serviceType,
	serviceId,
}: {
	serviceType: ServiceType;
	serviceId: string;
}) => {
	const [open, setOpen] = useState(false);
	const { data, isPending, error } = api.vault.preview.useQuery(
		{ serviceType, serviceId },
		{ enabled: open },
	);

	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger asChild>
				<Button type="button" variant="outline" size="sm">
					<Layers className="size-4" />
					Resolved
				</Button>
			</DialogTrigger>
			<DialogContent className="sm:max-w-3xl">
				<DialogHeader>
					<DialogTitle>Resolved variables</DialogTitle>
					<DialogDescription>
						What the next deploy passes to this service and which layer each
						value comes from. Secret values stay hidden. Uses the saved
						variables, so save your edits first.
					</DialogDescription>
				</DialogHeader>
				{error && <p className="text-sm text-destructive">{error.message}</p>}
				{isPending && !error && <ListSkeleton rowHeight={44} />}
				{data && data.length === 0 && (
					<p className="text-sm text-muted-foreground">
						This service has no variables.
					</p>
				)}
				{data && data.length > 0 && (
					<ul className="max-h-[60vh] divide-y divide-border/60 overflow-y-auto rounded-lg border border-border/70">
						{data.map((row) => (
							<li
								key={row.key}
								className="flex flex-col gap-1 px-3 py-2.5 sm:flex-row sm:items-start sm:gap-3"
							>
								<div className="flex min-w-0 flex-col gap-0.5 sm:w-2/5">
									<code className="truncate font-mono text-[13px] font-medium">
										{row.key}
									</code>
									{row.via.length > 0 && (
										<span className="truncate font-mono text-[11px] text-muted-foreground">
											{row.via.join(" → ")}
										</span>
									)}
								</div>
								<div className="flex min-w-0 flex-1 flex-col gap-1">
									<code className="font-mono text-[13px] break-all text-muted-foreground">
										{row.value || <span className="italic">empty</span>}
									</code>
									{row.error && (
										<span className="text-xs text-destructive">
											{row.error}
										</span>
									)}
								</div>
								<div className="flex shrink-0 items-center gap-1.5">
									<span className="flex items-center gap-1 text-xs text-muted-foreground">
										{row.secret && <Lock className="size-3" aria-hidden />}
										{row.secret ? "Secret" : "Plain"}
									</span>
									<Badge variant="outline">{SOURCE_LABEL[row.source]}</Badge>
								</div>
							</li>
						))}
					</ul>
				)}
			</DialogContent>
		</Dialog>
	);
};
