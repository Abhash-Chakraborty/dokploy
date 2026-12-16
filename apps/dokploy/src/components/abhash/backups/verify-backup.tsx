import { formatDistanceToNow } from "date-fns";
import { CircleCheck, CircleX, Loader2, Lock, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { AlertBlock } from "~/components/shared/alert-block";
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
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";
import { BackupKeyField } from "./backup-key-field";

type Target = { backupId?: string; volumeBackupId?: string };

const when = (date: Date | string) =>
	formatDistanceToNow(new Date(date), { addSuffix: true });

/** One line under a backup: how its last verify and monthly check went. */
export const LastVerify = (target: Target) => {
	const { data } = api.backupCrypt.lastResults.useQuery(target);
	if (!data) return null;
	const { verify, check } = data;
	const failedCheck = check && !check.passed ? check : null;
	if (!verify && !failedCheck) {
		return (
			<span className="text-xs text-muted-foreground">Never verified</span>
		);
	}
	return (
		<TooltipProvider delayDuration={0}>
			<span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
				{verify && (
					<Tooltip>
						<TooltipTrigger asChild>
							<span
								className={cn(
									"flex items-center gap-1",
									verify.passed ? "text-green-600" : "text-destructive",
								)}
							>
								{verify.passed ? (
									<CircleCheck className="size-3.5" />
								) : (
									<CircleX className="size-3.5" />
								)}
								{verify.passed ? "Verified" : "Verify failed"}{" "}
								{when(verify.checkedAt)}
							</span>
						</TooltipTrigger>
						<TooltipContent className="max-w-sm">
							{verify.file ? `${verify.file}: ` : ""}
							{verify.detail}
						</TooltipContent>
					</Tooltip>
				)}
				{failedCheck && (
					<Tooltip>
						<TooltipTrigger asChild>
							<span className="flex items-center gap-1 text-destructive">
								<CircleX className="size-3.5" />
								Monthly check failed {when(failedCheck.checkedAt)}
							</span>
						</TooltipTrigger>
						<TooltipContent className="max-w-sm">
							{failedCheck.detail}
						</TooltipContent>
					</Tooltip>
				)}
			</span>
		</TooltipProvider>
	);
};

/**
 * Restores the newest backup into a scratch target that never touches live
 * data, then shows and stores the result.
 */
export const VerifyBackup = (target: Target) => {
	const [open, setOpen] = useState(false);
	const [key, setKey] = useState("");
	const utils = api.useUtils();
	const latest = api.backupCrypt.latestFile.useQuery(target, {
		enabled: open,
		retry: false,
	});
	const verify = api.backupCrypt.verify.useMutation({
		onSettled: () => utils.backupCrypt.lastResults.invalidate(target),
	});
	const sealed = Boolean(latest.data?.sealed);
	const scratch = target.volumeBackupId
		? "a throwaway volume"
		: "a scratch database or temp folder";

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				setKey("");
				if (next) verify.reset();
			}}
		>
			<DialogTrigger asChild>
				<Button variant="outline" size="sm">
					<ShieldCheck className="size-4" />
					Verify
				</Button>
			</DialogTrigger>
			<DialogContent className="sm:max-w-xl">
				<DialogHeader>
					<DialogTitle>Verify the latest backup</DialogTitle>
					<DialogDescription>
						Restores it into {scratch}, checks what landed, then removes it
						again. Live data is not touched.
					</DialogDescription>
				</DialogHeader>

				<form
					className="flex flex-col gap-4"
					onSubmit={(event) => {
						event.preventDefault();
						verify.mutate({
							...target,
							decryptionKey: sealed ? key : undefined,
						});
					}}
				>
					<div className="rounded-md border px-3 py-2 text-sm">
						{latest.isPending ? (
							<span className="flex items-center gap-2 text-muted-foreground">
								<Loader2 className="size-4 animate-spin" />
								Finding the newest backup…
							</span>
						) : latest.error ? (
							<span className="text-destructive">{latest.error.message}</span>
						) : latest.data ? (
							<span className="flex flex-col gap-0.5">
								<span className="flex items-center gap-1.5 break-all font-medium">
									{sealed && (
										<Lock className="size-3.5 shrink-0 text-muted-foreground" />
									)}
									{latest.data.name}
								</span>
								<span className="text-xs text-muted-foreground">
									{latest.data.modifiedAt
										? `Uploaded ${when(latest.data.modifiedAt)}`
										: ""}
								</span>
							</span>
						) : (
							<span className="text-muted-foreground">
								No backup file in the destination yet.
							</span>
						)}
					</div>

					{sealed && (
						<BackupKeyField id="verify-key" value={key} onChange={setKey} />
					)}

					{verify.isPending && (
						<div className="flex flex-col items-center gap-2 py-4 text-sm text-muted-foreground">
							<Loader2 className="size-5 animate-spin" />
							<span>Restoring into {scratch}…</span>
						</div>
					)}

					{verify.error && (
						<AlertBlock type="error">{verify.error.message}</AlertBlock>
					)}

					{!verify.isPending && verify.data && (
						<AlertBlock type={verify.data.passed ? "success" : "error"}>
							<span className="flex flex-col gap-1">
								<span>
									{verify.data.passed ? "Passed. " : "Failed. "}
									{verify.data.detail}
								</span>
								<span className="text-xs opacity-80">
									Took {(verify.data.durationMs / 1000).toFixed(1)}s. The
									scratch copy was removed.
								</span>
							</span>
						</AlertBlock>
					)}

					<DialogFooter>
						<Button
							type="submit"
							isLoading={verify.isPending}
							disabled={!latest.data || (sealed && !key.trim())}
						>
							Verify
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
};
