import { MemoryStick } from "lucide-react";
import { toast } from "sonner";
import { formatBytes } from "~/components/dashboard/settings/servers/cleanup/server-cleanup";
import { DialogAction } from "~/components/shared/dialog-action";
import { Button } from "~/components/ui/button";
import { api } from "~/utils/api";

const KINDS = [
	"application",
	"postgres",
	"mysql",
	"mariadb",
	"mongo",
	"redis",
] as const;
type Kind = (typeof KINDS)[number];

const isKind = (value: string): value is Kind =>
	(KINDS as readonly string[]).includes(value);

/** A size suggestion from the last week of memory readings, if there is one. */
export const RightsizeHint = ({
	type,
	id,
	onApplied,
}: {
	type: string;
	id: string;
	onApplied?: () => void;
}) => {
	const kind = isKind(type) ? type : null;
	const utils = api.useUtils();
	const { data } = api.upkeep.rightsizing.useQuery(
		{ kind: kind ?? "application", id },
		{ enabled: !!kind && !!id, retry: false, refetchOnWindowFocus: false },
	);
	const apply = api.upkeep.applyRightsizing.useMutation({
		onSuccess: async (result) => {
			toast.success(
				`Reserves ${formatBytes(result.suggestedBytes)} from the next deploy`,
			);
			await utils.upkeep.rightsizing.invalidate();
			onApplied?.();
		},
		onError: (error) => toast.error(error.message),
	});
	const row = data?.[0];
	if (!kind || !row) return null;
	return (
		<div className="t-route flex flex-wrap items-center gap-3 rounded-lg bg-muted/40 p-3">
			<span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
				<MemoryStick className="size-4" aria-hidden />
			</span>
			<span className="flex min-w-0 flex-1 flex-col gap-0.5">
				<span className="text-sm font-medium">
					Suggested memory: {formatBytes(row.suggestedBytes)}
				</span>
				<span className="text-xs text-muted-foreground">
					Peak use over 7 days is {formatBytes(row.p95Bytes)}
					{row.currentBytes
						? `, under 30% of the ${formatBytes(row.currentBytes)} it reserves.`
						: " and it has no memory limit."}
				</span>
			</span>
			<DialogAction
				type="default"
				title={`Size this service to ${formatBytes(row.suggestedBytes)}?`}
				description={`Sets the memory reservation to ${formatBytes(row.suggestedBytes)} and the limit to ${formatBytes(row.suggestedBytes * 2)}. Nothing changes until the next deploy. If it then needs more than the limit, Docker restarts it.`}
				onClick={() => apply.mutate({ kind, id })}
			>
				<Button size="sm" variant="secondary" isLoading={apply.isPending}>
					Apply
				</Button>
			</DialogAction>
		</div>
	);
};
