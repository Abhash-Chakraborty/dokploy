import { ArrowRight, Loader2, RefreshCcw } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { AlertBlock } from "~/components/shared/alert-block";
import {
	AlertDialog,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { api } from "~/utils/api";
import { waitForTraefikUpdate } from "../web-server/update-traefik-version";

export type TraefikTarget = {
	serverId: string | null;
	name: string;
	version: string;
};

const parse = (version: string) =>
	(version.replace(/^v/, "").match(/^(\d+)\.(\d+)(?:\.(\d+))?/) ?? [])
		.slice(1)
		.map((part) => Number(part ?? 0));

const isOlder = (version: string, than: string) => {
	const a = parse(version);
	const b = parse(than);
	if (a.length === 0 || b.length === 0) return false;
	for (let i = 0; i < 3; i++) {
		if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
	}
	return false;
};

interface Props {
	targets: TraefikTarget[];
	onDone: () => void;
}

/** Runs the per-server Traefik update on every server behind the recommended version, one at a time. */
export const UpdateTraefikAll = ({ targets, onDone }: Props) => {
	const [open, setOpen] = useState(false);
	const [current, setCurrent] = useState<string | null>(null);
	const utils = api.useUtils();
	const { mutateAsync: updateTraefik } =
		api.settings.updateTraefik.useMutation();
	const { data: overview, isPending } =
		api.settings.getTraefikOverview.useQuery(
			{ serverId: targets[0]?.serverId ?? undefined },
			{ enabled: open && targets.length > 0, retry: false },
		);
	const recommended = overview?.recommendedVersion;
	const behind = recommended
		? targets.filter((target) => isOlder(target.version, recommended))
		: [];
	const running = current !== null;

	const run = async () => {
		for (const target of behind) {
			const serverId = target.serverId ?? undefined;
			setCurrent(target.name);
			try {
				await updateTraefik({ serverId });
				const result = await waitForTraefikUpdate(() =>
					utils.client.settings.getTraefikOverview.query({ serverId }),
				);
				if (result.ok) {
					toast.success(`Traefik updated on ${target.name}`);
				} else {
					toast.error(`Traefik update failed on ${target.name}`, {
						description:
							result.error ??
							`It isn't running v${recommended} yet. Check its Traefik logs.`,
					});
				}
			} catch (error) {
				toast.error(`Traefik update failed on ${target.name}`, {
					description: error instanceof Error ? error.message : undefined,
				});
			}
		}
		setCurrent(null);
		setOpen(false);
		onDone();
	};

	return (
		<AlertDialog open={open} onOpenChange={(next) => !running && setOpen(next)}>
			<AlertDialogTrigger asChild>
				<Button variant="ghost" size="sm" isLoading={running}>
					<RefreshCcw className="size-4" />
					Update Traefik
				</Button>
			</AlertDialogTrigger>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Update Traefik on all servers?</AlertDialogTitle>
					<AlertDialogDescription>
						{recommended
							? `Each server below moves to Traefik v${recommended}, one at a time.`
							: "Servers on an older Traefik move to the recommended version, one at a time."}
					</AlertDialogDescription>
				</AlertDialogHeader>
				{isPending ? (
					<div className="flex flex-col gap-2">
						<Skeleton className="h-5 w-full" />
						<Skeleton className="h-5 w-2/3" />
					</div>
				) : behind.length === 0 ? (
					<p className="text-sm text-muted-foreground">
						Every server already runs the recommended Traefik.
					</p>
				) : (
					<ul className="flex flex-col divide-y divide-border/70 text-sm">
						{behind.map((target) => (
							<li
								key={target.serverId ?? "local"}
								className="flex min-h-9 items-center justify-between gap-3"
							>
								<span className="flex items-center gap-2 truncate font-medium">
									{current === target.name && (
										<Loader2 className="size-3.5 animate-spin text-muted-foreground" />
									)}
									{target.name}
								</span>
								<span className="flex shrink-0 items-center gap-1.5 font-mono text-xs text-muted-foreground">
									v{target.version}
									<ArrowRight className="size-3" />v{recommended}
								</span>
							</li>
						))}
					</ul>
				)}
				{behind.length > 0 && (
					<AlertBlock type="warning">
						Traefik restarts on each server, so that server drops traffic for a
						few seconds. The next one starts after the last is back up.
					</AlertBlock>
				)}
				<AlertDialogFooter>
					<AlertDialogCancel disabled={running}>Cancel</AlertDialogCancel>
					<Button
						onClick={run}
						disabled={behind.length === 0 || running}
						isLoading={running}
					>
						{running
							? `Updating ${current}`
							: `Update ${behind.length} server${behind.length === 1 ? "" : "s"}`}
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};
