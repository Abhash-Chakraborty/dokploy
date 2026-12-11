import {
	AlertTriangle,
	Brush,
	PackageCheck,
	Play,
	ShieldAlert,
	Terminal,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { SelectionAction } from "~/components/shared/selection-bar";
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
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";
import { api } from "~/utils/api";

const fail = (error: Error) => toast.error(error.message);

/** Commands that can take a server out, typed out to confirm. */
const DANGEROUS =
	/\b(rm\s+-rf\s+\/(?!\w)|mkfs|dd\s+if=|shutdown|reboot|halt|iptables\s+-F|ufw\s+--force\s+reset|docker\s+system\s+prune\s+-a)/;

const RunCommand = ({
	servers,
	selected,
}: {
	servers: { serverId: string; name: string }[];
	selected: string[];
}) => {
	const [open, setOpen] = useState(false);
	const [command, setCommand] = useState("");
	const [mode, setMode] = useState<"parallel" | "rolling" | "serial">(
		"rolling",
	);
	const [batchSize, setBatchSize] = useState("5");
	const [stopOnFailure, setStopOnFailure] = useState(true);
	const [confirm, setConfirm] = useState("");
	const run = api.fleet.run.useMutation();
	const dangerous = DANGEROUS.test(command);
	const names = servers
		.filter((server) => selected.includes(server.serverId))
		.map((server) => server.name);

	return (
		<>
			<SelectionAction onClick={() => setOpen(true)}>
				<Terminal className="size-4" />
				Run command on {selected.length}
			</SelectionAction>
			<Dialog open={open} onOpenChange={setOpen}>
				<DialogContent className="sm:max-w-2xl">
					<DialogHeader>
						<DialogTitle>Run on {selected.length} server(s)</DialogTitle>
						<DialogDescription className="truncate">
							{names.join(", ")}
						</DialogDescription>
					</DialogHeader>
					<Textarea
						rows={5}
						spellCheck={false}
						className="font-mono text-xs"
						placeholder="docker ps"
						value={command}
						onChange={(event) => setCommand(event.target.value)}
					/>
					<div className="grid gap-3 sm:grid-cols-3">
						<div className="flex flex-col gap-1.5">
							<Label>How</Label>
							<Select
								value={mode}
								onValueChange={(value) =>
									setMode(value as "parallel" | "rolling" | "serial")
								}
							>
								<SelectTrigger>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="rolling">In batches</SelectItem>
									<SelectItem value="serial">One at a time</SelectItem>
									<SelectItem value="parallel">All at once</SelectItem>
								</SelectContent>
							</Select>
						</div>
						{mode === "rolling" && (
							<div className="flex flex-col gap-1.5">
								<Label>Batch size</Label>
								<Input
									value={batchSize}
									inputMode="numeric"
									onChange={(event) => setBatchSize(event.target.value)}
								/>
							</div>
						)}
						<div className="flex items-end justify-between gap-2 rounded-md p-3 bg-muted/40">
							<span className="text-sm">Stop on first failure</span>
							<Switch
								checked={stopOnFailure}
								onCheckedChange={setStopOnFailure}
							/>
						</div>
					</div>
					{dangerous && (
						<div className="flex flex-col gap-2 rounded-md border border-destructive/40 p-3 text-sm text-destructive">
							<span className="flex items-center gap-2">
								<AlertTriangle className="size-4" />
								This can destroy data. Type {selected.length} to confirm.
							</span>
							<Input
								value={confirm}
								placeholder={String(selected.length)}
								onChange={(event) => setConfirm(event.target.value)}
							/>
						</div>
					)}
					<DialogFooter>
						<Button
							isLoading={run.isPending}
							disabled={
								!command || (dangerous && confirm !== String(selected.length))
							}
							onClick={async () => {
								await run
									.mutateAsync({
										action: "exec",
										serverIds: selected,
										command,
										mode,
										batchSize: Number(batchSize) || 5,
										stopOnFailure,
									})
									.then((result) => {
										toast.success(
											result.approvalId
												? "Waiting for approval"
												: "Running. Follow it in Activity.",
										);
										setOpen(false);
										setCommand("");
										setConfirm("");
									})
									.catch(fail);
							}}
						>
							<Play className="size-4" />
							Run
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
};

const startedToast = (result: { approvalId?: string | null }) =>
	toast.success(
		result.approvalId
			? "Waiting for approval"
			: "Started. Follow it in Activity.",
	);

/** Bulk actions for the servers picked in the Servers list. */
export const FleetBulkActions = ({
	servers,
	selected,
}: {
	servers: { serverId: string; name: string }[];
	selected: string[];
}) => {
	const run = api.fleet.run.useMutation();
	const act = async (
		action: "patch" | "cleanup",
		extra: Record<string, unknown> = {},
	) => {
		await run
			.mutateAsync({ action, serverIds: selected, ...extra } as never)
			.then(startedToast)
			.catch(fail);
	};
	return (
		<>
			<SelectionAction onClick={() => act("cleanup")}>
				<Brush className="size-4" />
				Reclaim disk
			</SelectionAction>
			<SelectionAction
				onClick={() => act("patch", { batchSize: 1, reboot: true })}
			>
				<PackageCheck className="size-4" />
				Patch
			</SelectionAction>
			<RunCommand servers={servers} selected={selected} />
		</>
	);
};

export const AcceptHostKey = ({ serverId }: { serverId: string }) => {
	const utils = api.useUtils();
	const acceptKey = api.fleet.acceptHostKey.useMutation();
	return (
		<Button
			variant="outline"
			size="sm"
			className="h-7 gap-1 text-xs"
			isLoading={acceptKey.isPending}
			onClick={async () => {
				await acceptKey
					.mutateAsync({ serverId })
					.then(async () => {
						toast.success("New host key accepted");
						await utils.fleet.list.invalidate();
					})
					.catch(fail);
			}}
		>
			<ShieldAlert className="size-3.5" />
			Accept new host key
		</Button>
	);
};

export const useApplyBaseline = () => {
	const run = api.fleet.run.useMutation();
	return (serverId: string) =>
		run
			.mutateAsync({
				action: "bootstrap",
				serverId,
				baseline: true,
				hardenSsh: true,
				installDocker: false,
			})
			.then(startedToast)
			.catch(fail);
};
