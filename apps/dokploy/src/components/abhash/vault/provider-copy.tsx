import { formatDistanceToNow } from "date-fns";
import { CloudUpload } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertBlock } from "~/components/shared/alert-block";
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
import { Label } from "~/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import { api } from "~/utils/api";

type CopyStatus = {
	enabled: boolean;
	lastSyncedAt: Date | string | null;
	lastError: string | null;
};

const ago = (date: Date | string) =>
	formatDistanceToNow(new Date(date), { addSuffix: true });

/** The copy's state next to the provider's name. */
export const ProviderCopyBadge = ({ copy }: { copy?: CopyStatus }) => {
	if (!copy) return null;
	if (!copy.enabled) return <Badge variant="outline">Copy paused</Badge>;
	if (copy.lastError) return <Badge variant="destructive">Copy failing</Badge>;
	if (!copy.lastSyncedAt) return <Badge variant="secondary">Copying…</Badge>;
	return (
		<Badge variant="secondary" title={`Last written ${ago(copy.lastSyncedAt)}`}>
			Copy up to date
		</Badge>
	);
};

export const ProviderCopyButton = ({
	vaultProviderId,
	providerName,
	onChange,
}: {
	vaultProviderId: string;
	providerName: string;
	onChange?: () => void;
}) => {
	const [open, setOpen] = useState(false);
	const utils = api.useUtils();
	const info = api.secretMirror.forProvider.useQuery(
		{ vaultProviderId },
		{ enabled: open, refetchInterval: open ? 5_000 : false },
	);
	const canEdit =
		!!info.data?.isOwner &&
		info.data.supported &&
		!info.data.needsServiceAccount;
	const targets = api.secretMirror.targets.useQuery(
		{ vaultProviderId },
		{ enabled: open && canEdit, retry: false },
	);
	const save = api.secretMirror.save.useMutation();
	const syncNow = api.secretMirror.syncNow.useMutation();
	const remove = api.secretMirror.remove.useMutation();

	const mirror = info.data?.mirror ?? null;
	const [target, setTarget] = useState("");
	const [includeRecovery, setIncludeRecovery] = useState(true);
	const [includeSecrets, setIncludeSecrets] = useState(true);

	useEffect(() => {
		if (!open || !info.data) return;
		setTarget(mirror?.target ?? "");
		setIncludeRecovery(mirror?.includeRecovery ?? true);
		setIncludeSecrets(mirror?.includeSecrets ?? true);
		// Only when the dialog opens or the saved copy changes, not on every poll.
	}, [open, mirror?.id, mirror?.target]);

	const refresh = async () => {
		await utils.secretMirror.invalidate();
		onChange?.();
	};

	const onSave = async () => {
		const targetName = targets.data?.find((t) => t.id === target)?.name ?? "";
		await save
			.mutateAsync({
				vaultProviderId,
				target,
				targetName,
				enabled: true,
				includeRecovery,
				includeSecrets,
			})
			.then(async () => {
				toast.success(
					mirror ? "Copy settings saved" : "Dokploy is writing the copy now",
				);
				await refresh();
			})
			.catch((error) => toast.error(error.message));
	};

	const failed = info.data?.items?.failed ?? [];

	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger asChild>
				<Button
					variant="ghost"
					size="icon"
					aria-label="Keep a copy here"
					title="Keep a copy here"
					className="text-muted-foreground"
				>
					<CloudUpload className="size-4" />
				</Button>
			</DialogTrigger>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>Keep a copy in {providerName}</DialogTitle>
					<DialogDescription>
						Dokploy writes here the moment something changes. If this server is
						lost, the keys to restore it from its backups are waiting in{" "}
						{providerName}.
					</DialogDescription>
				</DialogHeader>

				{info.isPending ? (
					<p className="text-muted-foreground text-sm">Loading…</p>
				) : !info.data?.supported ? (
					<AlertBlock type="info">
						This provider can only be read from for now. Keeping a copy works
						with 1Password.
					</AlertBlock>
				) : info.data.needsServiceAccount ? (
					<AlertBlock type="warning">
						Copies need a 1Password service account token. Edit this provider
						and switch it from Connect server to service account token.
					</AlertBlock>
				) : (
					<div className="flex flex-col gap-5">
						{!info.data.isOwner && (
							<AlertBlock type="info">
								Only the organization owner can change where Dokploy keeps
								copies.
							</AlertBlock>
						)}

						<div className="grid gap-2">
							<Label>Vault</Label>
							<Select
								value={target}
								onValueChange={setTarget}
								disabled={!canEdit}
							>
								<SelectTrigger>
									<SelectValue
										placeholder={
											targets.isPending ? "Loading vaults…" : "Pick a vault"
										}
									>
										{mirror && target === mirror.target && !targets.data
											? mirror.targetName || mirror.target
											: undefined}
									</SelectValue>
								</SelectTrigger>
								<SelectContent>
									{targets.data?.map((vault) => (
										<SelectItem key={vault.id} value={vault.id}>
											{vault.name}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
							{targets.error ? (
								<p className="text-destructive text-xs">
									{targets.error.message}
								</p>
							) : (
								<p className="text-muted-foreground text-xs">
									Use a vault of its own, such as “Server Recovery”, that only
									admins can open. The token needs read and write access to it.
								</p>
							)}
						</div>

						<div className="flex flex-col gap-3">
							<div className="flex items-start justify-between gap-4">
								<Label
									htmlFor={`${vaultProviderId}-recovery`}
									className="grid gap-0.5 font-normal"
								>
									<span className="font-medium text-sm">Recovery keys</span>
									<span className="text-muted-foreground text-xs">
										Vault keyring, auth secret, database keys and backup storage
										keys. Without them a backup restores, but its secrets can't
										be read.
									</span>
								</Label>
								<Switch
									id={`${vaultProviderId}-recovery`}
									checked={includeRecovery}
									onCheckedChange={setIncludeRecovery}
									disabled={!canEdit}
								/>
							</div>
							<div className="flex items-start justify-between gap-4">
								<Label
									htmlFor={`${vaultProviderId}-secrets`}
									className="grid gap-0.5 font-normal"
								>
									<span className="font-medium text-sm">
										Every vault secret
									</span>
									<span className="text-muted-foreground text-xs">
										One item per secret, tagged with its project, so people can
										find them in {providerName}.
									</span>
								</Label>
								<Switch
									id={`${vaultProviderId}-secrets`}
									checked={includeSecrets}
									onCheckedChange={setIncludeSecrets}
									disabled={!canEdit}
								/>
							</div>
						</div>

						{mirror && (
							<div className="flex flex-col gap-2 rounded-md border p-3 text-sm">
								<div className="flex items-center justify-between gap-2">
									<ProviderCopyBadge copy={mirror} />
									<span className="text-muted-foreground text-xs">
										{mirror.lastSyncedAt
											? `Last written ${ago(mirror.lastSyncedAt)}`
											: "Not written yet"}
										{info.data.items
											? ` · ${info.data.items.synced} items`
											: ""}
									</span>
								</div>
								{mirror.lastError && (
									<p className="whitespace-pre-wrap text-destructive text-xs">
										{mirror.lastError}
										{mirror.nextAttemptAt
											? `\nNext try ${ago(mirror.nextAttemptAt)}.`
											: ""}
									</p>
								)}
								{failed.length > 0 && !mirror.lastError && (
									<ul className="text-destructive text-xs">
										{failed.slice(0, 5).map((item) => (
											<li key={item.title}>
												{item.title}: {item.error}
											</li>
										))}
									</ul>
								)}
							</div>
						)}
					</div>
				)}

				{canEdit && (
					<DialogFooter className="gap-2 sm:justify-between">
						{mirror ? (
							<div className="flex gap-2">
								<Button
									variant="outline"
									isLoading={syncNow.isPending}
									onClick={async () => {
										await syncNow
											.mutateAsync({ vaultProviderId })
											.then(async (result) => {
												toast.success(
													result.failed
														? `${result.failed} item(s) failed`
														: `Up to date: ${result.written} written, ${result.unchanged} unchanged`,
												);
												await refresh();
											})
											.catch((error) => toast.error(error.message));
									}}
								>
									Write now
								</Button>
								<Button
									variant="ghost"
									className="text-destructive"
									isLoading={remove.isPending}
									onClick={async () => {
										await remove
											.mutateAsync({ vaultProviderId })
											.then(async () => {
												toast.success(
													`Stopped. Items already in ${providerName} stay there.`,
												);
												await refresh();
											})
											.catch((error) => toast.error(error.message));
									}}
								>
									Stop copying
								</Button>
							</div>
						) : (
							<span />
						)}
						<Button
							onClick={onSave}
							isLoading={save.isPending}
							disabled={!target || (!includeRecovery && !includeSecrets)}
						>
							{mirror ? "Save" : "Start copying"}
						</Button>
					</DialogFooter>
				)}
			</DialogContent>
		</Dialog>
	);
};
