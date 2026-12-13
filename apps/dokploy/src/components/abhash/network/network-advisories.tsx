import { AlertTriangle, ArrowRight, CheckCircle2, Info } from "lucide-react";
import { Tile } from "~/components/shared/layout";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";
import { useNetworkScope } from "./network-shared";

const SHOWN_NAMES = 4;

const TAB_LABEL: Record<string, string> = {
	devices: "Devices",
	rules: "Access rules",
	routes: "Routes",
	keys: "Join keys",
};

export const AdvisoriesTile = ({
	onOpen,
}: {
	onOpen: (tab: string) => void;
}) => {
	const { data, isPending, isError } = api.secureNetwork.advisories.useQuery(
		useNetworkScope(),
		{ staleTime: 60_000 },
	);
	if (isError) return null;
	const warnings = data?.filter((item) => item.level === "warning").length ?? 0;

	return (
		<Tile
			span={12}
			title={
				<span className="flex items-center gap-2">
					Advice
					{data && data.length > 0 && (
						<Badge variant={warnings ? "yellow" : "blue"}>
							{warnings
								? `${warnings} to fix`
								: `${data.length} ${data.length === 1 ? "note" : "notes"}`}
						</Badge>
					)}
				</span>
			}
			description="Checked against the usual practices each time this page loads."
		>
			{isPending ? (
				<div className="grid gap-3 px-4 pb-4 sm:px-5">
					<Skeleton className="h-12 w-full" />
					<Skeleton className="h-12 w-4/5" />
				</div>
			) : !data?.length ? (
				<div className="flex items-center gap-2.5 px-4 pb-4 text-sm text-muted-foreground sm:px-5">
					<CheckCircle2 className="size-4 text-emerald-500" />
					Nothing to fix: no open rules, no expiring servers, no long-lived
					keys.
				</div>
			) : (
				<ul className="divide-y divide-border/60 border-t border-border/60">
					{data.map((item) => {
						const Icon = item.level === "warning" ? AlertTriangle : Info;
						const names = item.names ?? [];
						return (
							<li
								key={item.id}
								className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-start sm:px-5"
							>
								<Icon
									className={cn(
										"mt-0.5 size-4 shrink-0",
										item.level === "warning"
											? "text-amber-500"
											: "text-blue-500/80",
									)}
								/>
								<div className="min-w-0 flex-1 space-y-1.5">
									<p className="text-sm font-medium">{item.title}</p>
									<p className="text-sm text-muted-foreground">{item.detail}</p>
									{names.length > 0 && (
										<div className="flex flex-wrap gap-1.5 pt-0.5">
											{names.slice(0, SHOWN_NAMES).map((name) => (
												<Badge
													key={name}
													variant="blank"
													className="max-w-56 truncate"
												>
													{name}
												</Badge>
											))}
											{names.length > SHOWN_NAMES && (
												<Badge variant="blank">
													+{names.length - SHOWN_NAMES} more
												</Badge>
											)}
										</div>
									)}
								</div>
								<Button
									variant="ghost"
									size="sm"
									className="self-start"
									onClick={() => onOpen(item.tab)}
								>
									{TAB_LABEL[item.tab] ?? "Open"}
									<ArrowRight className="size-3.5" />
								</Button>
							</li>
						);
					})}
				</ul>
			)}
		</Tile>
	);
};
