import { RotateCw } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Tile, type TileSpan } from "~/components/shared/layout";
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
import { Skeleton } from "~/components/ui/skeleton";
import { api } from "~/utils/api";

export const EncryptionKeyRotation = ({ span }: { span: TileSpan }) => {
	const [open, setOpen] = useState(false);
	const [typed, setTyped] = useState("");
	const preview = api.secrets.rotationPreview.useQuery(undefined, {
		enabled: open,
	});
	const rotate = api.secrets.rotateEncryptionKey.useMutation();
	return (
		<Tile
			span={span}
			title={
				<span className="flex items-center gap-2">
					Encryption key
					<Badge variant="outline">AES-256-GCM</Badge>
				</span>
			}
			description="The key that encrypts variables, SSH keys and stored credentials in the database."
			actions={
				<Dialog
					open={open}
					onOpenChange={(next) => {
						setOpen(next);
						setTyped("");
					}}
				>
					<DialogTrigger asChild>
						<Button variant="outline" size="sm">
							<RotateCw className="size-4" />
							Rotate key
						</Button>
					</DialogTrigger>
					<DialogContent>
						<DialogHeader>
							<DialogTitle>Rotate the encryption key</DialogTitle>
							<DialogDescription>
								Dokploy makes a new key and re-encrypts every stored value in
								one transaction. If anything fails, nothing changes and the old
								key stays.
							</DialogDescription>
						</DialogHeader>
						{preview.isPending ? (
							<div className="space-y-2">
								<Skeleton className="h-5 w-2/3" />
								<Skeleton className="h-16 w-full" />
							</div>
						) : preview.data ? (
							<div className="space-y-3">
								<p className="text-sm">
									<span className="font-medium tabular-nums">
										{preview.data.values}
									</span>{" "}
									value{preview.data.values === 1 ? "" : "s"} will be
									re-encrypted
									{preview.data.vaultKeys
										? ", and the vault's data keys rewrapped under a new master key."
										: "."}
								</p>
								{preview.data.columns.length > 0 && (
									<div className="max-h-40 overflow-auto rounded-md border bg-muted/20 p-2 font-mono text-xs">
										{preview.data.columns.map((c) => (
											<div
												key={`${c.table}.${c.column}`}
												className="flex justify-between gap-4"
											>
												<span className="text-muted-foreground">
													{c.table}.{c.column}
												</span>
												<span className="tabular-nums">{c.values}</span>
											</div>
										))}
									</div>
								)}
								<p className="text-xs text-muted-foreground">
									Database backups taken before now still need the old key.
									Download it from backup settings first if you keep them.
								</p>
								<Input
									value={typed}
									onChange={(e) => setTyped(e.target.value)}
									placeholder="Type ROTATE to confirm"
									aria-label="Type ROTATE to confirm"
								/>
							</div>
						) : null}
						<DialogFooter>
							<Button
								disabled={typed !== "ROTATE"}
								isLoading={rotate.isPending}
								onClick={async () => {
									await rotate
										.mutateAsync({ confirm: "ROTATE" })
										.then((r) => {
											toast.success(
												`Key rotated. ${r.rewritten} value${r.rewritten === 1 ? "" : "s"} re-encrypted.`,
											);
											setOpen(false);
										})
										.catch((error: Error) => toast.error(error.message));
								}}
							>
								Rotate key
							</Button>
						</DialogFooter>
					</DialogContent>
				</Dialog>
			}
		>
			<p className="text-[13px] text-muted-foreground">
				Rotate it when someone who could read the server leaves, or on a
				schedule. Each rotation lands in the audit log.
			</p>
		</Tile>
	);
};
