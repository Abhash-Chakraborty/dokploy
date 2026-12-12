import { ArrowUpRight, PackageCheck, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { AlertBlock } from "~/components/shared/alert-block";
import { EmptyState } from "~/components/shared/layout";
import { ListSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";
import { toastDeployOutcome } from "./outcome";

/** Sends the image this application runs to another application, without a build. */
export const PromoteDialog = ({ applicationId }: { applicationId: string }) => {
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [targetId, setTargetId] = useState<string | null>(null);
	const { data, isPending } = api.deploys.promoteTargets.useQuery(
		{ applicationId },
		{ enabled: open },
	);
	const promote = api.deploys.promote.useMutation();
	const targets = useMemo(() => {
		const q = query.trim().toLowerCase();
		const list = data?.targets ?? [];
		if (!q) return list;
		return list.filter((t) =>
			`${t.projectName} ${t.environmentName} ${t.name}`
				.toLowerCase()
				.includes(q),
		);
	}, [data, query]);
	const target = data?.targets.find((t) => t.applicationId === targetId);
	const best = data?.targets[0]?.score ?? 0;

	const submit = async () => {
		if (!targetId) return;
		try {
			const result = await promote.mutateAsync({
				sourceApplicationId: applicationId,
				targetApplicationId: targetId,
			});
			toastDeployOutcome(
				result,
				`Promoting to ${target?.environmentName}/${target?.name}`,
			);
			setOpen(false);
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Could not promote");
		}
	};

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (!next) setTargetId(null);
			}}
		>
			<DialogTrigger asChild>
				<Button variant="secondary">
					<ArrowUpRight className="size-4" />
					Promote to…
				</Button>
			</DialogTrigger>
			<DialogContent className="sm:max-w-xl">
				<DialogHeader>
					<DialogTitle>Promote this image</DialogTitle>
					<DialogDescription>
						Deploy the exact image running here on another application, with no
						build. It keeps its own variables, domains and deploy settings.
					</DialogDescription>
				</DialogHeader>
				{isPending ? (
					<ListSkeleton rowHeight={52} columns={2} />
				) : data?.refusal ? (
					<AlertBlock type="warning">{data.refusal}</AlertBlock>
				) : (
					<div className="flex min-w-0 flex-col gap-3">
						<div className="flex min-w-0 items-center gap-2 rounded-lg bg-muted/60 px-3 py-2">
							<PackageCheck className="size-4 shrink-0 text-emerald-500" />
							<span
								className="truncate font-mono text-xs"
								title={data?.image ?? ""}
							>
								{data?.image}
							</span>
						</div>
						<div className="relative">
							<Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
							<Input
								value={query}
								onChange={(event) => setQuery(event.target.value)}
								placeholder="Search applications"
								className="pl-8"
							/>
						</div>
						{targets.length === 0 ? (
							<EmptyState
								icon={ArrowUpRight}
								title={
									data?.targets.length ? "No matches" : "No other applications"
								}
								description={
									data?.targets.length
										? "Try the environment or project name."
										: "Create the same app in another environment (Duplicate on the project page does it), then promote to it."
								}
							/>
						) : (
							<ul
								aria-label="Applications"
								className="flex max-h-72 flex-col divide-y divide-border/70 overflow-y-auto rounded-lg border"
							>
								{targets.map((t) => (
									<li key={t.applicationId}>
										<button
											type="button"
											aria-pressed={t.applicationId === targetId}
											onClick={() => setTargetId(t.applicationId)}
											className={cn(
												"flex w-full min-w-0 items-center gap-3 px-3 py-2.5 text-left transition-colors duration-100 hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none",
												t.applicationId === targetId &&
													"bg-primary/10 hover:bg-primary/10",
											)}
										>
											<div className="flex min-w-0 flex-1 flex-col">
												<span className="truncate text-sm font-medium">
													{t.name}
												</span>
												<span className="truncate text-[13px] text-muted-foreground">
													{t.projectName} · {t.environmentName}
												</span>
											</div>
											{t.score === best && best >= 5 && (
												<Badge variant="green">Likely match</Badge>
											)}
										</button>
									</li>
								))}
							</ul>
						)}
					</div>
				)}
				<DialogFooter>
					<Button variant="ghost" onClick={() => setOpen(false)}>
						Cancel
					</Button>
					<Button
						onClick={() => void submit()}
						disabled={!targetId || !!data?.refusal}
						isLoading={promote.isPending}
					>
						{target ? `Deploy to ${target.environmentName}` : "Deploy"}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};
