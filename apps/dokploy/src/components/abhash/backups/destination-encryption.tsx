import { KeyRound } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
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
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Switch } from "~/components/ui/switch";
import { api } from "~/utils/api";

/**
 * Turns age encryption on for one destination. Only the encryption setting
 * is sent, so the bucket keys don't have to be entered again.
 */
export const DestinationEncryption = ({
	destinationId,
	onSaved,
}: {
	destinationId: string;
	onSaved?: () => void;
}) => {
	const [open, setOpen] = useState(false);
	const [enabled, setEnabled] = useState(false);
	const [useOwnKey, setUseOwnKey] = useState(false);
	const [recipient, setRecipient] = useState("");
	const { data, refetch } = api.backupCrypt.destinationEncryption.useQuery(
		{ destinationId },
		{ enabled: open },
	);
	const save = api.backupCrypt.setDestinationEncryption.useMutation();

	useEffect(() => {
		if (!data) return;
		setEnabled(data.enabled);
		setUseOwnKey(Boolean(data.ownRecipient));
		setRecipient(data.ownRecipient ?? "");
	}, [data]);

	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger asChild>
				<Button
					variant="ghost"
					size="icon"
					aria-label="Backup encryption"
					className="text-muted-foreground"
				>
					<KeyRound className="size-4" />
				</Button>
			</DialogTrigger>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>Backup encryption</DialogTitle>
					<DialogDescription>
						Backups to this destination are locked with a public key before they
						leave the server. Dokploy can't open them: a restore asks for the
						secret key.
					</DialogDescription>
				</DialogHeader>

				<form
					className="flex flex-col gap-4"
					onSubmit={async (event) => {
						event.preventDefault();
						try {
							await save.mutateAsync({
								destinationId,
								enabled,
								recipient: useOwnKey ? recipient.trim() : null,
							});
							toast.success(
								enabled ? "Backups will be encrypted" : "Encryption turned off",
							);
							await refetch();
							onSaved?.();
							setOpen(false);
						} catch (error) {
							toast.error(
								error instanceof Error ? error.message : "Could not save",
							);
						}
					}}
				>
					<div className="flex items-center justify-between gap-4">
						<Label htmlFor="age-encryption">Encrypt with the master key</Label>
						<Switch
							id="age-encryption"
							checked={enabled}
							onCheckedChange={setEnabled}
						/>
					</div>

					{enabled && !useOwnKey && data && !data.masterRecipient && (
						<AlertBlock type="warning">
							There is no master key yet. Set one up under Settings, Recovery,
							or give this destination its own key.
						</AlertBlock>
					)}

					{enabled && (
						<div className="flex flex-col gap-3 rounded-md border p-3">
							<div className="flex items-center justify-between gap-4">
								<Label htmlFor="age-own-key">Use its own key instead</Label>
								<Switch
									id="age-own-key"
									checked={useOwnKey}
									onCheckedChange={setUseOwnKey}
								/>
							</div>
							{useOwnKey ? (
								<div className="flex flex-col gap-1.5">
									<Input
										className="font-mono text-xs"
										spellCheck={false}
										placeholder="age1…"
										value={recipient}
										onChange={(event) => setRecipient(event.target.value)}
									/>
									<p className="text-xs text-muted-foreground">
										The public key only. Keep its secret key somewhere safe:
										restores from this destination will need it.
									</p>
								</div>
							) : (
								<p className="text-xs text-muted-foreground">
									Restores need the master key from your password manager.
								</p>
							)}
						</div>
					)}

					{enabled && data?.legacyCrypt && (
						<p className="text-xs text-muted-foreground">
							This destination also has the older rclone encryption. New backups
							use the key above; existing .bin backups still restore with the
							stored key.
						</p>
					)}

					<p className="text-xs text-muted-foreground">
						Existing backups stay as they are. The next backup to this
						destination is the first one encrypted.
					</p>

					<DialogFooter>
						<Button
							type="submit"
							isLoading={save.isPending}
							disabled={enabled && useOwnKey && !recipient.trim()}
						>
							Save
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
};
