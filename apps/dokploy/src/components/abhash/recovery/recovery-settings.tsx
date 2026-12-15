import { Link } from "@tanstack/react-router";
import { formatDistanceToNow } from "date-fns";
import { Copy, KeyRound } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertBlock } from "~/components/shared/alert-block";
import {
	Bento,
	KeyValue,
	KeyValueList,
	Tile,
} from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { TileSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Label } from "~/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Textarea } from "~/components/ui/textarea";
import { api } from "~/utils/api";

const ago = (date: Date | string) =>
	formatDistanceToNow(new Date(date), { addSuffix: true });

const fail = (error: { message: string }) => toast.error(error.message);

const shortKey = (key: string) => `${key.slice(0, 10)}…${key.slice(-6)}`;

/**
 * One master key. Its public half seals the keys that open the backups, next
 * to every backup and again whenever a key changes; its private half goes to
 * the owner's password manager and never stays here.
 */
const MasterKey = () => {
	const utils = api.useUtils();
	const { data } = api.secretMirror.bucketCopy.useQuery(undefined, {
		refetchInterval: 10_000,
	});
	const { data: status } = api.recovery.status.useQuery();
	const newKey = api.secretMirror.newAgeKey.useMutation();
	const save = api.secretMirror.bucketCopySave.useMutation();
	const sealNow = api.secretMirror.bucketCopySyncNow.useMutation();
	const remove = api.secretMirror.bucketCopyRemove.useMutation();

	const mirror = data?.mirror?.enabled ? data.mirror : null;
	const [destinationId, setDestinationId] = useState("");
	const [pair, setPair] = useState<{
		identity: string;
		recipient: string;
	} | null>(null);
	const [saved, setSaved] = useState(false);

	useEffect(() => {
		if (!data) return;
		setDestinationId(
			data.mirror?.destinationId ??
				status?.selfBackup?.destinationId ??
				data.destinations[0]?.destinationId ??
				"",
		);
	}, [data, status?.selfBackup?.destinationId]);

	if (!data) return <TileSkeleton span={7} lines={4} />;

	const refresh = async () => {
		await utils.secretMirror.bucketCopy.invalidate();
		await utils.recovery.status.invalidate();
	};

	const generate = async () => {
		await newKey
			.mutateAsync()
			.then((p) => {
				setPair(p);
				setSaved(false);
			})
			.catch(fail);
	};

	const turnOn = async () => {
		if (!pair) return;
		await save
			.mutateAsync({
				destinationId,
				recipient: pair.recipient,
				enabled: true,
				includeRecovery: true,
				includeSecrets: data.mirror?.includeSecrets ?? false,
			})
			.then(async () => {
				setPair(null);
				setSaved(false);
				toast.success("Recovery is on");
				await refresh();
			})
			.catch(fail);
	};

	if (!data.isOwner) {
		return (
			<Tile span={7} title="Master key">
				<p className="text-sm text-muted-foreground">
					Only the owner can set up recovery.
				</p>
			</Tile>
		);
	}

	if (data.destinations.length === 0) {
		return (
			<Tile span={7} title="Master key">
				<p className="text-sm text-muted-foreground">
					Recovery writes to the bucket your backups go to.{" "}
					<Link
						to="/dashboard/settings/destinations"
						className="underline underline-offset-4"
					>
						Add a backup destination
					</Link>{" "}
					first.
				</p>
			</Tile>
		);
	}

	const keyBlock = pair && (
		<AlertBlock type="warning">
			<div className="flex flex-col gap-2">
				<span>
					This is your master key. It is shown once and not kept on this server.
					Save it in your password manager now; a restore needs it.
				</span>
				<Textarea
					readOnly
					aria-label="Master key"
					className="font-mono text-xs"
					rows={2}
					value={pair.identity}
				/>
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div className="flex items-center gap-2">
						<Checkbox
							id="recovery-saved"
							checked={saved}
							onCheckedChange={(v) => setSaved(v === true)}
						/>
						<Label htmlFor="recovery-saved" className="font-normal">
							I saved it in my password manager
						</Label>
					</div>
					<Button
						size="sm"
						variant="outline"
						onClick={async () => {
							await navigator.clipboard
								.writeText(pair.identity)
								.then(() => toast.success("Master key copied"))
								.catch(() => toast.error("Couldn't copy; select it instead"));
						}}
					>
						<Copy className="size-4" />
						Copy
					</Button>
				</div>
			</div>
		</AlertBlock>
	);

	const bucketPicker = (
		<div className="flex flex-col gap-1.5">
			<Label htmlFor="recovery-destination">Backup bucket</Label>
			<Select value={destinationId} onValueChange={setDestinationId}>
				<SelectTrigger id="recovery-destination">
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
	);

	if (!mirror) {
		return (
			<Tile
				span={7}
				title="Master key"
				description="Lets you restore this Dokploy on a new server with nothing but the bucket and this key."
				footer={
					pair ? (
						<Button
							size="sm"
							disabled={!saved || !destinationId}
							isLoading={save.isPending}
							onClick={turnOn}
						>
							Turn on recovery
						</Button>
					) : (
						<Button
							size="sm"
							disabled={!destinationId}
							isLoading={newKey.isPending}
							onClick={generate}
						>
							<KeyRound className="size-4" />
							Set up recovery
						</Button>
					)
				}
			>
				<p className="text-sm text-muted-foreground">
					Dokploy seals its keys (vault keyring, database keys, auth secret)
					with a master key and writes them next to every backup. You keep the
					master key; this server keeps only its public half.
				</p>
				{bucketPicker}
				{keyBlock}
			</Tile>
		);
	}

	return (
		<Tile
			span={7}
			title={
				<span className="flex items-center gap-2">
					Master key
					{mirror.lastError ? (
						<Badge variant="destructive">Failing</Badge>
					) : (
						<Badge variant="secondary">On</Badge>
					)}
				</span>
			}
			description="Sealed next to every backup, and again whenever a key changes."
			footer={
				pair ? (
					<>
						<Button
							size="sm"
							disabled={!saved}
							isLoading={save.isPending}
							onClick={turnOn}
						>
							Use the new key
						</Button>
						<Button size="sm" variant="ghost" onClick={() => setPair(null)}>
							Cancel
						</Button>
					</>
				) : (
					<>
						<Button
							size="sm"
							variant="outline"
							isLoading={sealNow.isPending}
							onClick={async () => {
								await sealNow
									.mutateAsync()
									.then(async () => {
										toast.success("Keys sealed");
										await refresh();
									})
									.catch(fail);
							}}
						>
							Seal now
						</Button>
						<Button
							size="sm"
							variant="outline"
							isLoading={newKey.isPending}
							onClick={generate}
						>
							New master key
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
											"Recovery is off. Bundles already in the bucket stay there.",
										);
										await refresh();
									})
									.catch(fail);
							}}
						>
							Turn off
						</Button>
					</>
				)
			}
		>
			{mirror.lastError && (
				<AlertBlock type="error">{mirror.lastError}</AlertBlock>
			)}
			<KeyValueList>
				<KeyValue label="Public key">
					<span className="truncate font-mono text-xs">
						{mirror.recipient ? shortKey(mirror.recipient) : "none"}
					</span>
				</KeyValue>
				<KeyValue label="Bucket">
					{data.destinations.find(
						(d) => d.destinationId === mirror.destinationId,
					)?.name ?? "removed"}
				</KeyValue>
				<KeyValue label="Keys sealed">
					{mirror.lastSyncedAt ? ago(mirror.lastSyncedAt) : "writing…"}
				</KeyValue>
				<KeyValue label="Last backup">
					{status?.lastBackup ? (
						<>
							{ago(status.lastBackup.createdAt)}
							{status.lastBackup.status === "error" && (
								<Badge variant="destructive">failed</Badge>
							)}
						</>
					) : (
						"none yet"
					)}
				</KeyValue>
			</KeyValueList>
			{status && !status.selfBackup && (
				<AlertBlock type="warning">
					There is no Dokploy backup to restore yet.{" "}
					<Link
						to="/dashboard/backups"
						hash="dokploy-backups"
						className="underline underline-offset-4"
					>
						Turn on the Dokploy backup
					</Link>{" "}
					on the same bucket.
				</AlertBlock>
			)}
			{status?.selfBackup && !status.sameBucket && (
				<AlertBlock type="warning">
					The Dokploy backup goes to a different bucket, so its backups get no
					key bundle. Pick that bucket for recovery.
				</AlertBlock>
			)}
			{pair && bucketPicker}
			{keyBlock}
		</Tile>
	);
};

export const RecoverySettings = () => (
	<PageContainer>
		<PageHeader
			title="Recovery"
			description="Get this Dokploy back on a new server, with your projects, services and secrets."
		/>
		<Bento>
			<MasterKey />
			<Tile
				span={5}
				title="Restore from a backup"
				description="Replaces everything on this server with a backup."
				footer={
					<Button size="sm" variant="outline" asChild>
						<Link to="/restore">Restore from a backup</Link>
					</Button>
				}
			>
				<p className="text-sm text-muted-foreground">
					On a new server, choose Restore from a backup on the first screen
					instead of creating an account. You need the bucket's access keys and
					your master key.
				</p>
			</Tile>
		</Bento>
	</PageContainer>
);
