import { formatDistanceToNow } from "date-fns";
import { Copy, KeyRound } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertBlock } from "~/components/shared/alert-block";
import { Tile, type TileSpan } from "~/components/shared/layout";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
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
import { ProviderCopyBadge } from "./provider-copy";

const ago = (date: Date | string) =>
	formatDistanceToNow(new Date(date), { addSuffix: true });

const fail = (error: { message: string }) => toast.error(error.message);

/**
 * An age-encrypted copy of the recovery keys in a backup bucket. Works with
 * nothing but the bucket Dokploy already backs up to; the one thing the owner
 * keeps elsewhere is the private key, which never stays on this server.
 */
export const BucketCopy = ({ span }: { span: TileSpan }) => {
	const utils = api.useUtils();
	const { data } = api.secretMirror.bucketCopy.useQuery(undefined, {
		refetchInterval: 10_000,
	});
	const newKey = api.secretMirror.newAgeKey.useMutation();
	const save = api.secretMirror.bucketCopySave.useMutation();
	const syncNow = api.secretMirror.bucketCopySyncNow.useMutation();
	const remove = api.secretMirror.bucketCopyRemove.useMutation();

	const mirror = data?.mirror ?? null;
	const [destinationId, setDestinationId] = useState("");
	const [recipient, setRecipient] = useState("");
	const [identity, setIdentity] = useState<string | null>(null);
	const [saved, setSaved] = useState(false);
	const [includeRecovery, setIncludeRecovery] = useState(true);
	const [includeSecrets, setIncludeSecrets] = useState(false);

	useEffect(() => {
		if (!data) return;
		setDestinationId(
			data.mirror?.destinationId ?? data.destinations[0]?.destinationId ?? "",
		);
		setRecipient(data.mirror?.recipient ?? "");
		if (data.mirror) {
			setIncludeRecovery(data.mirror.includeRecovery);
			setIncludeSecrets(data.mirror.includeSecrets);
		}
	}, [data]);

	if (!data?.isOwner) return null;

	const refresh = () => utils.secretMirror.bucketCopy.invalidate();
	const keyChanged = recipient.trim() !== (mirror?.recipient ?? "");
	// A key made here only counts once the owner says it's stored somewhere.
	const keyReady = recipient.trim() !== "" && (!identity || saved);

	const submit = async (enabled: boolean) => {
		await save
			.mutateAsync({
				destinationId,
				recipient: recipient.trim(),
				enabled,
				includeRecovery,
				includeSecrets,
			})
			.then(async () => {
				setIdentity(null);
				setSaved(false);
				toast.success(enabled ? "Copy saved, writing now" : "Copy paused");
				await refresh();
			})
			.catch(fail);
	};

	if (data.destinations.length === 0) {
		return (
			<Tile
				span={span}
				title="Recovery copy"
				description="An encrypted copy of the recovery keys in your backup bucket."
			>
				<p className="text-muted-foreground text-sm">
					Add a backup destination first; the copy is written to its bucket.
				</p>
			</Tile>
		);
	}

	return (
		<Tile
			span={span}
			title={
				<span className="flex items-center gap-2">
					Recovery copy
					<ProviderCopyBadge copy={mirror ?? undefined} />
				</span>
			}
			description={`Written to ${data.folder}/ in a backup bucket on every change, encrypted to a key only you hold.`}
			footer={
				<>
					<Button
						size="sm"
						disabled={!destinationId || !keyReady}
						isLoading={save.isPending}
						onClick={() => submit(true)}
					>
						{mirror?.enabled ? "Save" : "Start copying"}
					</Button>
					{mirror?.enabled && (
						<>
							<Button
								size="sm"
								variant="outline"
								isLoading={syncNow.isPending}
								onClick={async () => {
									await syncNow
										.mutateAsync()
										.then(async (r) => {
											toast.success(
												`${r.written} written, ${r.unchanged} unchanged${r.failed ? `, ${r.failed} failed` : ""}`,
											);
											await refresh();
										})
										.catch(fail);
								}}
							>
								Write now
							</Button>
							<Button
								size="sm"
								variant="ghost"
								isLoading={remove.isPending}
								onClick={async () => {
									await remove
										.mutateAsync()
										.then(async () => {
											toast.success(
												"Stopped. Files already in the bucket stay there.",
											);
											await refresh();
										})
										.catch(fail);
								}}
							>
								Stop copying
							</Button>
						</>
					)}
				</>
			}
		>
			{mirror?.lastError && (
				<AlertBlock type="error">{mirror.lastError}</AlertBlock>
			)}
			{mirror?.lastSyncedAt && !mirror.lastError && (
				<p className="text-muted-foreground text-xs">
					Last written {ago(mirror.lastSyncedAt)}
					{data.items ? `, ${data.items.synced} file(s)` : ""}.
				</p>
			)}

			<div className="flex flex-col gap-1.5">
				<Label htmlFor="bucket-copy-destination">Backup destination</Label>
				<Select value={destinationId} onValueChange={setDestinationId}>
					<SelectTrigger id="bucket-copy-destination">
						<SelectValue placeholder="Pick a destination" />
					</SelectTrigger>
					<SelectContent>
						{data.destinations.map((d) => (
							<SelectItem key={d.destinationId} value={d.destinationId}>
								{d.name} ({d.bucket})
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</div>

			<div className="flex flex-col gap-1.5">
				<Label htmlFor="bucket-copy-recipient">Public key</Label>
				<div className="flex gap-2">
					<Input
						id="bucket-copy-recipient"
						className="font-mono text-xs"
						placeholder="age1…"
						value={recipient}
						onChange={(e) => {
							setRecipient(e.target.value);
							setIdentity(null);
							setSaved(false);
						}}
					/>
					<Button
						size="sm"
						variant="outline"
						isLoading={newKey.isPending}
						onClick={async () => {
							await newKey
								.mutateAsync()
								.then((pair) => {
									setIdentity(pair.identity);
									setRecipient(pair.recipient);
									setSaved(false);
								})
								.catch(fail);
						}}
					>
						<KeyRound className="size-4" />
						New key
					</Button>
				</div>
				<p className="text-muted-foreground text-xs">
					Paste an age public key you already have, or make a new pair here.
					{mirror && keyChanged
						? " Saving a different key rewrites every file with it."
						: ""}
				</p>
			</div>

			{identity && (
				<AlertBlock type="warning">
					<div className="flex flex-col gap-2">
						<span>
							This private key is shown once and isn't kept on the server.
							Without it the copy can't be opened. Save it in your password
							manager now.
						</span>
						<Textarea
							readOnly
							aria-label="Private key"
							className="font-mono text-xs"
							rows={2}
							value={identity}
						/>
						<div className="flex items-center justify-between gap-2">
							<div className="flex items-center gap-2">
								<Checkbox
									id="bucket-copy-saved"
									checked={saved}
									onCheckedChange={(v) => setSaved(v === true)}
								/>
								<Label htmlFor="bucket-copy-saved" className="font-normal">
									I saved it in my password manager
								</Label>
							</div>
							<Button
								size="sm"
								variant="outline"
								onClick={async () => {
									await navigator.clipboard
										.writeText(identity)
										.then(() => toast.success("Private key copied"))
										.catch(() =>
											toast.error("Couldn't copy; select it instead"),
										);
								}}
							>
								<Copy className="size-4" />
								Copy
							</Button>
						</div>
					</div>
				</AlertBlock>
			)}

			<div className="flex items-center justify-between gap-4">
				<Label
					htmlFor="bucket-copy-recovery"
					className="grid gap-0.5 font-normal"
				>
					<span className="font-medium text-sm">Recovery keys</span>
					<span className="text-muted-foreground text-xs">
						Vault keyring, auth secret, database keys and backup storage keys.
					</span>
				</Label>
				<Switch
					id="bucket-copy-recovery"
					checked={includeRecovery}
					onCheckedChange={setIncludeRecovery}
				/>
			</div>
			<div className="flex items-center justify-between gap-4">
				<Label
					htmlFor="bucket-copy-secrets"
					className="grid gap-0.5 font-normal"
				>
					<span className="font-medium text-sm">Every vault secret</span>
					<span className="text-muted-foreground text-xs">
						One file per secret. Not needed to restore, since the backup holds
						them; useful if you want them readable without Dokploy.
					</span>
				</Label>
				<Switch
					id="bucket-copy-secrets"
					checked={includeSecrets}
					onCheckedChange={setIncludeSecrets}
				/>
			</div>
		</Tile>
	);
};
