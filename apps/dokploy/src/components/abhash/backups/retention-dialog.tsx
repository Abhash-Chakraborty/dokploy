import { CalendarClock } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "~/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { api } from "~/utils/api";

type Tiers = { last: number; daily: number; weekly: number; monthly: number };

const EMPTY: Tiers = { last: 0, daily: 0, weekly: 0, monthly: 0 };
const SUGGESTED: Tiers = { last: 3, daily: 7, weekly: 4, monthly: 6 };

const FIELDS: { key: keyof Tiers; label: string; hint: string }[] = [
	{ key: "last", label: "Latest", hint: "Newest backups, whatever their age" },
	{ key: "daily", label: "Daily", hint: "Newest backup of each day" },
	{ key: "weekly", label: "Weekly", hint: "Newest backup of each week" },
	{ key: "monthly", label: "Monthly", hint: "Newest backup of each month" },
];

export const describeTiers = (tiers: Tiers | undefined) =>
	tiers
		? [
				tiers.last && `${tiers.last} latest`,
				tiers.daily && `${tiers.daily}d`,
				tiers.weekly && `${tiers.weekly}w`,
				tiers.monthly && `${tiers.monthly}m`,
			]
				.filter(Boolean)
				.join(" · ")
		: null;

export const RetentionDialog = ({
	jobId,
	jobName,
	current,
}: {
	jobId: string;
	jobName: string;
	current: Tiers | undefined;
}) => {
	const utils = api.useUtils();
	const [open, setOpen] = useState(false);
	const [tiers, setTiers] = useState<Tiers>(current ?? EMPTY);
	const save = api.abhashBackups.setRetention.useMutation();

	useEffect(() => {
		if (open) setTiers(current ?? SUGGESTED);
	}, [open, current]);

	const submit = async (next: Tiers | null) => {
		await save
			.mutateAsync({ jobId, tiers: next })
			.then(async () => {
				toast.success(next ? "Retention saved" : "Back to keep latest");
				await utils.abhashBackups.retention.invalidate();
				setOpen(false);
			})
			.catch((error: Error) => toast.error(error.message));
	};

	return (
		<>
			<Button
				variant="ghost"
				size="icon-sm"
				aria-label={`Retention for ${jobName}`}
				title="Retention"
				onClick={() => setOpen(true)}
			>
				<CalendarClock className="size-4" />
			</Button>
			<Dialog open={open} onOpenChange={setOpen}>
				<DialogContent className="sm:max-w-md">
					<DialogHeader>
						<DialogTitle>Retention for {jobName}</DialogTitle>
						<DialogDescription>
							After each run, backups no rule keeps are deleted from the
							destination. This replaces the job's "keep latest" count.
						</DialogDescription>
					</DialogHeader>
					<form
						id="retention-form"
						className="grid grid-cols-2 gap-3"
						onSubmit={(event) => {
							event.preventDefault();
							void submit(tiers);
						}}
					>
						{FIELDS.map((field) => (
							<div key={field.key} className="flex flex-col gap-1.5">
								<Label htmlFor={`retention-${field.key}`}>{field.label}</Label>
								<Input
									id={`retention-${field.key}`}
									type="number"
									inputMode="numeric"
									min={0}
									max={1000}
									value={tiers[field.key]}
									onChange={(event) =>
										setTiers((prev) => ({
											...prev,
											[field.key]: Math.max(
												0,
												Math.min(1000, Number(event.target.value) || 0),
											),
										}))
									}
								/>
								<span className="text-xs text-muted-foreground">
									{field.hint}
								</span>
							</div>
						))}
					</form>
					<DialogFooter className="gap-2 sm:justify-between">
						{current ? (
							<Button
								variant="ghost"
								disabled={save.isPending}
								onClick={() => submit(null)}
							>
								Use keep latest
							</Button>
						) : (
							<span />
						)}
						<Button
							type="submit"
							form="retention-form"
							isLoading={save.isPending}
							disabled={
								tiers.last + tiers.daily + tiers.weekly + tiers.monthly === 0
							}
						>
							Save
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
};
