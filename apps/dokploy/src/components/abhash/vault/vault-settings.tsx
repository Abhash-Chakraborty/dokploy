import { Link } from "@tanstack/react-router";
import { formatDistanceToNow } from "date-fns";
import {
	Copy,
	DownloadCloud,
	Eye,
	History,
	KeyRound,
	Lock,
	PenLine,
	Plus,
	RotateCw,
	Search,
	Trash2,
	Upload,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { AlertBlock } from "~/components/shared/alert-block";
import { DialogAction } from "~/components/shared/dialog-action";
import {
	Bento,
	EmptyState,
	StatTile,
	Tile,
	type TileSpan,
} from "~/components/shared/layout";
import { TileSkeleton } from "~/components/shared/skeletons";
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
import { Label } from "~/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Textarea } from "~/components/ui/textarea";
import { api, type RouterOutputs } from "~/utils/api";
import { BucketCopy } from "./bucket-copy";
import { EncryptionKeyRotation } from "./encryption-key-rotation";
import { ReminderSettings } from "./reminder-settings";
import { SecretAccessDialog } from "./secret-access";
import { SecretStatusBadge } from "./secret-status";

type Secret = RouterOutputs["vault"]["list"][number];
type ScopeType = "organization" | "project" | "environment";

const fail = (error: Error) => toast.error(error.message);

const ScopePicker = ({
	scopeType,
	scopeId,
	onChange,
	canUseOrganization,
}: {
	scopeType: ScopeType;
	scopeId: string;
	onChange: (scopeType: ScopeType, scopeId: string) => void;
	canUseOrganization: boolean;
}) => {
	const { data: scopes } = api.vault.scopes.useQuery();
	return (
		<div className="grid gap-3 sm:grid-cols-2">
			<div className="flex flex-col gap-1.5">
				<Label>Available in</Label>
				<Select
					value={scopeType}
					onValueChange={(value) => onChange(value as ScopeType, "")}
				>
					<SelectTrigger>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{canUseOrganization && (
							<SelectItem value="organization">Every project</SelectItem>
						)}
						<SelectItem value="project">One project</SelectItem>
						<SelectItem value="environment">One environment</SelectItem>
					</SelectContent>
				</Select>
			</div>
			{scopeType !== "organization" && (
				<div className="flex flex-col gap-1.5">
					<Label>{scopeType === "project" ? "Project" : "Environment"}</Label>
					<Select
						value={scopeId}
						onValueChange={(value) => onChange(scopeType, value)}
					>
						<SelectTrigger>
							<SelectValue placeholder="Choose…" />
						</SelectTrigger>
						<SelectContent>
							{scopes?.flatMap((project) =>
								scopeType === "project"
									? [
											<SelectItem
												key={project.projectId}
												value={project.projectId}
											>
												{project.name}
											</SelectItem>,
										]
									: project.environments.map((environment) => (
											<SelectItem
												key={environment.environmentId}
												value={environment.environmentId}
											>
												{project.name} / {environment.name}
											</SelectItem>
										)),
							)}
						</SelectContent>
					</Select>
				</div>
			)}
		</div>
	);
};

const toIso = (day: string) =>
	day ? new Date(`${day}T00:00:00Z`).toISOString() : null;

const toDays = (value: string) => {
	const days = Number.parseInt(value, 10);
	return Number.isInteger(days) && days > 0 ? days : null;
};

const LifecycleFields = ({
	expiresOn,
	rotateEvery,
	onExpiresOn,
	onRotateEvery,
}: {
	expiresOn: string;
	rotateEvery: string;
	onExpiresOn: (value: string) => void;
	onRotateEvery: (value: string) => void;
}) => (
	<div className="grid gap-3 sm:grid-cols-2">
		<div className="flex flex-col gap-1.5">
			<Label htmlFor="secret-expires">Expires on</Label>
			<Input
				id="secret-expires"
				type="date"
				value={expiresOn}
				onChange={(e) => onExpiresOn(e.target.value)}
			/>
		</div>
		<div className="flex flex-col gap-1.5">
			<Label htmlFor="secret-rotate">Rotate every (days)</Label>
			<Input
				id="secret-rotate"
				inputMode="numeric"
				placeholder="90"
				value={rotateEvery}
				onChange={(e) => onRotateEvery(e.target.value.replace(/\D/g, ""))}
			/>
		</div>
	</div>
);

export const CreateSecret = ({
	canUseOrganization,
}: {
	canUseOrganization: boolean;
}) => {
	const utils = api.useUtils();
	const [open, setOpen] = useState(false);
	const [name, setName] = useState("");
	const [description, setDescription] = useState("");
	const [value, setValue] = useState("");
	const [scopeType, setScopeType] = useState<ScopeType>(
		canUseOrganization ? "organization" : "project",
	);
	const [scopeId, setScopeId] = useState("");
	const [expiresOn, setExpiresOn] = useState("");
	const [rotateEvery, setRotateEvery] = useState("");
	const create = api.vault.create.useMutation();

	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger asChild>
				<Button>
					<Plus className="size-4" />
					New secret
				</Button>
			</DialogTrigger>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>New secret</DialogTitle>
					<DialogDescription>
						The value is write-only: once saved, nobody but the organization
						owner can read it back. Use it anywhere with{" "}
						<code>{"${{secret.NAME}}"}</code>.
					</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-3">
					<div className="grid gap-3 sm:grid-cols-2">
						<div className="flex flex-col gap-1.5">
							<Label>Name</Label>
							<Input
								value={name}
								placeholder="STRIPE_API_KEY"
								onChange={(e) => setName(e.target.value.toUpperCase())}
							/>
						</div>
						<div className="flex flex-col gap-1.5">
							<Label>Description</Label>
							<Input
								value={description}
								placeholder="Live key for billing"
								onChange={(e) => setDescription(e.target.value)}
							/>
						</div>
					</div>
					<ScopePicker
						scopeType={scopeType}
						scopeId={scopeId}
						canUseOrganization={canUseOrganization}
						onChange={(type, id) => {
							setScopeType(type);
							setScopeId(id);
						}}
					/>
					<div className="flex flex-col gap-1.5">
						<Label>Value</Label>
						<Textarea
							value={value}
							rows={3}
							spellCheck={false}
							onChange={(e) => setValue(e.target.value)}
						/>
					</div>
					<LifecycleFields
						expiresOn={expiresOn}
						rotateEvery={rotateEvery}
						onExpiresOn={setExpiresOn}
						onRotateEvery={setRotateEvery}
					/>
				</div>
				<DialogFooter>
					<Button
						isLoading={create.isPending}
						onClick={async () => {
							await create
								.mutateAsync({
									name,
									description,
									value,
									tags: [],
									expiresAt: toIso(expiresOn),
									rotateEveryDays: toDays(rotateEvery),
									scopeType,
									scopeId: scopeType === "organization" ? undefined : scopeId,
								})
								.then(async () => {
									toast.success(`${name} saved`);
									await utils.vault.list.invalidate();
									setOpen(false);
									setName("");
									setDescription("");
									setValue("");
									setExpiresOn("");
									setRotateEvery("");
								})
								.catch(fail);
						}}
					>
						Save secret
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};

const RotateValue = ({ secret }: { secret: Secret }) => {
	const utils = api.useUtils();
	const [open, setOpen] = useState(false);
	const [value, setValue] = useState("");
	const setSecret = api.vault.setValue.useMutation();
	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger asChild>
				<Button
					variant="ghost"
					size="icon"
					aria-label={`New value for ${secret.name}`}
				>
					<RotateCw className="size-4" />
				</Button>
			</DialogTrigger>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>New value for {secret.name}</DialogTitle>
					<DialogDescription>
						Saved as version {secret.currentVersion + 1}. Services pick it up on
						their next deploy.
					</DialogDescription>
				</DialogHeader>
				<Textarea
					rows={3}
					spellCheck={false}
					value={value}
					onChange={(e) => setValue(e.target.value)}
				/>
				<DialogFooter>
					<Button
						isLoading={setSecret.isPending}
						onClick={async () => {
							await setSecret
								.mutateAsync({ id: secret.id, value })
								.then(async () => {
									toast.success("Value updated");
									await utils.vault.list.invalidate();
									setOpen(false);
									setValue("");
								})
								.catch(fail);
						}}
					>
						Save
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};

const Reveal = ({ secret }: { secret: Secret }) => {
	const [open, setOpen] = useState(false);
	const [password, setPassword] = useState("");
	const [value, setValue] = useState<string | null>(null);
	const reveal = api.vault.reveal.useMutation();
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				setValue(null);
				setPassword("");
			}}
		>
			<DialogTrigger asChild>
				<Button
					variant="ghost"
					size="icon"
					aria-label={`Reveal ${secret.name}`}
				>
					<Eye className="size-4" />
				</Button>
			</DialogTrigger>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Reveal {secret.name}</DialogTitle>
					<DialogDescription>
						Confirm with your password. This is audited.
					</DialogDescription>
				</DialogHeader>
				{value === null ? (
					<Input
						type="password"
						autoComplete="current-password"
						value={password}
						placeholder="Your password"
						onChange={(e) => setPassword(e.target.value)}
					/>
				) : (
					<div className="flex items-start gap-2">
						<pre className="flex-1 overflow-auto rounded-md bg-muted/40 p-3 font-mono text-xs whitespace-pre-wrap break-all">
							{value}
						</pre>
						<Button
							variant="ghost"
							size="icon"
							aria-label="Copy"
							onClick={async () => {
								await navigator.clipboard.writeText(value);
								toast.success("Copied");
							}}
						>
							<Copy className="size-4" />
						</Button>
					</div>
				)}
				{value === null && (
					<DialogFooter>
						<Button
							isLoading={reveal.isPending}
							onClick={async () => {
								await reveal
									.mutateAsync({ id: secret.id, password })
									.then((r) => setValue(r.value))
									.catch(fail);
							}}
						>
							Reveal
						</Button>
					</DialogFooter>
				)}
			</DialogContent>
		</Dialog>
	);
};

const plural = (count: number, word: string) =>
	`${count} ${word}${count === 1 ? "" : "s"}`;

const Versions = ({ secret }: { secret: Secret }) => {
	const utils = api.useUtils();
	const [open, setOpen] = useState(false);
	const { data } = api.vault.versions.useQuery(
		{ id: secret.id },
		{ enabled: open },
	);
	const { data: usage } = api.vault.usage.useQuery(
		{ id: secret.id },
		{ enabled: open },
	);
	const restore = api.vault.restoreVersion.useMutation();
	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger asChild>
				<Button
					variant="ghost"
					size="icon"
					aria-label={`History and usage of ${secret.name}`}
				>
					<History className="size-4" />
				</Button>
			</DialogTrigger>
			<DialogContent className="sm:max-w-xl">
				<DialogHeader>
					<DialogTitle>{secret.name}</DialogTitle>
					<DialogDescription>
						Where it is referenced, where deploys read it, and its versions.
					</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-2">
					<p className="text-sm font-medium">Referenced by</p>
					{!usage ? (
						<p className="text-xs text-muted-foreground">Loading…</p>
					) : usage.references.length === 0 ? (
						<p className="text-xs text-muted-foreground">
							No service, environment or project references it.
						</p>
					) : (
						<ul className="divide-y divide-border/60 rounded-lg border border-border/70 text-sm">
							{usage.references.map((reference) => (
								<li
									key={`${reference.type}-${reference.id}`}
									className="flex items-center gap-2 px-3 py-2"
								>
									{reference.path ? (
										<Link
											to={reference.path}
											className="truncate font-medium hover:underline"
										>
											{reference.name}
										</Link>
									) : (
										<span className="truncate font-medium">
											{reference.name}
										</span>
									)}
									<span className="ml-auto shrink-0 truncate text-xs text-muted-foreground">
										{[reference.projectName, reference.environmentName]
											.filter(Boolean)
											.join(" / ") || reference.type}
									</span>
								</li>
							))}
						</ul>
					)}
				</div>
				<div className="flex flex-col gap-2">
					<p className="text-sm font-medium">Read at deploy</p>
					{usage && usage.environments.length > 0 ? (
						<ul className="divide-y divide-border/60 rounded-lg border border-border/70 text-sm">
							{usage.environments.map((environment) => (
								<li
									key={environment.environmentId}
									className="flex items-center gap-2 px-3 py-2"
								>
									<span className="truncate">{environment.label}</span>
									<span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
										{plural(environment.resolveCount, "time")} · last{" "}
										{formatDistanceToNow(new Date(environment.lastUsedAt), {
											addSuffix: true,
										})}
									</span>
								</li>
							))}
						</ul>
					) : (
						<p className="text-xs text-muted-foreground">
							No deploy has read it yet.
						</p>
					)}
				</div>
				<div className="flex flex-col gap-2">
					<p className="text-sm font-medium">Versions</p>
					<ul className="divide-y divide-border/60 rounded-lg border border-border/70 text-sm">
						{data?.versions.map((version) => (
							<li
								key={version.version}
								className="flex items-center gap-2 px-3 py-2"
							>
								<span className="font-medium">v{version.version}</span>
								<span className="text-xs text-muted-foreground">
									{formatDistanceToNow(new Date(version.createdAt), {
										addSuffix: true,
									})}
								</span>
								{version.version === secret.currentVersion ? (
									<Badge variant="green" className="ml-auto">
										current
									</Badge>
								) : (
									<Button
										variant="ghost"
										size="sm"
										className="ml-auto"
										onClick={async () => {
											await restore
												.mutateAsync({
													id: secret.id,
													version: version.version,
												})
												.then(async () => {
													toast.success(`Restored v${version.version}`);
													await utils.vault.invalidate();
												})
												.catch(fail);
										}}
									>
										Make current
									</Button>
								)}
							</li>
						))}
					</ul>
				</div>
			</DialogContent>
		</Dialog>
	);
};

const dayOf = (value: Date | string | null) =>
	value ? new Date(value).toISOString().slice(0, 10) : "";

const EditSecret = ({ secret }: { secret: Secret }) => {
	const utils = api.useUtils();
	const [open, setOpen] = useState(false);
	const [description, setDescription] = useState(secret.description);
	const [expiresOn, setExpiresOn] = useState(dayOf(secret.expiresAt));
	const [rotateEvery, setRotateEvery] = useState(
		secret.rotateEveryDays ? String(secret.rotateEveryDays) : "",
	);
	const update = api.vault.update.useMutation();
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (next) {
					setDescription(secret.description);
					setExpiresOn(dayOf(secret.expiresAt));
					setRotateEvery(
						secret.rotateEveryDays ? String(secret.rotateEveryDays) : "",
					);
				}
			}}
		>
			<DialogTrigger asChild>
				<Button variant="ghost" size="icon" aria-label={`Edit ${secret.name}`}>
					<PenLine className="size-4" />
				</Button>
			</DialogTrigger>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Edit {secret.name}</DialogTitle>
					<DialogDescription>
						Leave both dates empty for a secret that never expires and has no
						rotation schedule.
					</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-3">
					<div className="flex flex-col gap-1.5">
						<Label htmlFor="secret-description">Description</Label>
						<Input
							id="secret-description"
							value={description}
							onChange={(e) => setDescription(e.target.value)}
						/>
					</div>
					<LifecycleFields
						expiresOn={expiresOn}
						rotateEvery={rotateEvery}
						onExpiresOn={setExpiresOn}
						onRotateEvery={setRotateEvery}
					/>
				</div>
				<DialogFooter>
					<Button
						isLoading={update.isPending}
						onClick={async () => {
							await update
								.mutateAsync({
									id: secret.id,
									description,
									tags: secret.tags,
									expiresAt: toIso(expiresOn),
									rotateEveryDays: toDays(rotateEvery),
								})
								.then(async () => {
									toast.success("Saved");
									await utils.vault.list.invalidate();
									setOpen(false);
								})
								.catch(fail);
						}}
					>
						Save
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};

const MarkRotated = ({ secret }: { secret: Secret }) => {
	const utils = api.useUtils();
	const mark = api.vault.markRotated.useMutation();
	return (
		<Button
			variant="outline"
			size="sm"
			isLoading={mark.isPending}
			onClick={async () => {
				await mark
					.mutateAsync({ id: secret.id })
					.then(async () => {
						toast.success(`${secret.name} marked rotated`);
						await utils.vault.list.invalidate();
					})
					.catch(fail);
			}}
		>
			Mark rotated
		</Button>
	);
};

const RecoveryKit = () => {
	const [open, setOpen] = useState(false);
	const [passphrase, setPassphrase] = useState("");
	const exportKit = api.vault.exportRecoveryKit.useMutation();
	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger asChild>
				<Button variant="outline">
					<DownloadCloud className="size-4" />
					Recovery kit
				</Button>
			</DialogTrigger>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Download the recovery kit</DialogTitle>
					<DialogDescription>
						The master key, sealed with a passphrase. Without it, lost secrets
						stay lost — keep it off this server.
					</DialogDescription>
				</DialogHeader>
				<Input
					type="password"
					value={passphrase}
					placeholder="Passphrase (at least 12 characters)"
					onChange={(e) => setPassphrase(e.target.value)}
				/>
				<DialogFooter>
					<Button
						isLoading={exportKit.isPending}
						onClick={async () => {
							await exportKit
								.mutateAsync({ passphrase })
								.then((kit) => {
									const url = URL.createObjectURL(
										new Blob([JSON.stringify(kit, null, 2)], {
											type: "application/json",
										}),
									);
									const link = document.createElement("a");
									link.href = url;
									link.download = "dokploy-vault-recovery-kit.json";
									link.click();
									URL.revokeObjectURL(url);
									setOpen(false);
									setPassphrase("");
								})
								.catch(fail);
						}}
					>
						Download
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};

const RestoreKit = () => {
	const utils = api.useUtils();
	const [open, setOpen] = useState(false);
	const [kit, setKit] = useState("");
	const [passphrase, setPassphrase] = useState("");
	const importKit = api.vault.importRecoveryKit.useMutation();
	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger asChild>
				<Button variant="outline">
					<Upload className="size-4" />
					Restore key
				</Button>
			</DialogTrigger>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Restore the master key</DialogTitle>
					<DialogDescription>
						Paste a recovery kit. Existing keys are kept.
					</DialogDescription>
				</DialogHeader>
				<Textarea
					rows={6}
					value={kit}
					spellCheck={false}
					placeholder="{ ... }"
					onChange={(e) => setKit(e.target.value)}
				/>
				<Input
					type="password"
					value={passphrase}
					placeholder="Passphrase"
					onChange={(e) => setPassphrase(e.target.value)}
				/>
				<DialogFooter>
					<Button
						isLoading={importKit.isPending}
						onClick={async () => {
							await importKit
								.mutateAsync({ kit, passphrase })
								.then(async (r) => {
									toast.success(`Restored ${r.keyIds.length} key(s)`);
									await utils.vault.invalidate();
									setOpen(false);
									setKit("");
									setPassphrase("");
								})
								.catch(fail);
						}}
					>
						Restore
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};

const CredentialEncryption = ({ span }: { span: TileSpan }) => {
	const utils = api.useUtils();
	const { data: status } = api.vault.status.useQuery();
	const setEncryption = api.vault.setCredentialEncryption.useMutation();
	if (!status) return null;
	const on = status.credentialsEncrypted;
	return (
		<Tile
			span={span}
			title={
				<span className="flex items-center gap-2">
					Stored credentials
					<Badge variant={on ? "green" : "outline"}>
						{on ? "encrypted" : "plain"}
					</Badge>
				</span>
			}
			description="How Dokploy keeps the credentials it already stores."
			actions={
				<Button
					variant={on ? "outline" : "default"}
					size="sm"
					isLoading={setEncryption.isPending}
					onClick={async () => {
						await setEncryption
							.mutateAsync({ enabled: !on })
							.then(async (r) => {
								toast.success(
									r.jobId
										? "Conversion started — follow it in Activity"
										: `Converted ${r.changed} value(s)`,
								);
								await utils.vault.status.invalidate();
							})
							.catch(fail);
					}}
				>
					{on ? "Turn off encryption" : "Encrypt them"}
				</Button>
			}
		>
			<p className="text-[13px] text-muted-foreground">
				SSH keys, S3 and registry credentials, git and notification tokens and
				database passwords. Reversible.
			</p>
		</Tile>
	);
};

const lifecycleLine = (secret: Secret) => {
	const parts: string[] = [];
	if (secret.expiresAt) {
		parts.push(
			`Expires ${formatDistanceToNow(new Date(secret.expiresAt), { addSuffix: true })}`,
		);
	}
	if (secret.rotationDueAt) {
		parts.push(
			`rotate ${formatDistanceToNow(new Date(secret.rotationDueAt), { addSuffix: true })}`,
		);
	}
	return parts.join(" · ");
};

const usageLine = (secret: Secret) => {
	const where =
		secret.referenceCount > 0
			? `Referenced ${plural(secret.referenceCount, "time")}`
			: "Not referenced";
	const read = secret.lastUsedAt
		? `read ${plural(secret.resolveCount, "time")}, last ${formatDistanceToNow(new Date(secret.lastUsedAt), { addSuffix: true })}`
		: "never read";
	return `${where} · ${read}`;
};

const NEEDS_ROTATION = new Set([
	"expired",
	"expiring",
	"rotation-overdue",
	"rotation-due",
]);

const SecretTile = ({
	secret,
	canReveal,
	isAdmin,
}: {
	secret: Secret;
	canReveal: boolean;
	isAdmin: boolean;
}) => {
	const utils = api.useUtils();
	const remove = api.vault.remove.useMutation();
	const lifecycle = lifecycleLine(secret);
	return (
		<Tile
			span={4}
			bodyClassName="gap-2"
			footer={
				<>
					<Badge variant="outline">{secret.scopeLabel}</Badge>
					<span className="text-xs text-muted-foreground tabular-nums">
						v{secret.currentVersion}
					</span>
					<div className="ml-auto flex items-center">
						<Versions secret={secret} />
						{secret.myRight === "manage" && (
							<>
								<EditSecret secret={secret} />
								<RotateValue secret={secret} />
								<SecretAccessDialog secret={secret} />
							</>
						)}
						{(canReveal ||
							(secret.myRight !== "use" &&
								Object.values(secret.access ?? {}).some(
									(list) => (list?.length ?? 0) > 0,
								))) && <Reveal secret={secret} />}
						{isAdmin && (
							<DialogAction
								title={`Delete ${secret.name}?`}
								description={
									secret.referenceCount > 0
										? `${plural(secret.referenceCount, "place")} still reference it; their next deploy will fail.`
										: "Nothing references it."
								}
								type="destructive"
								onClick={async () => {
									await remove
										.mutateAsync({ id: secret.id, force: true })
										.then(async () => {
											toast.success(`${secret.name} deleted`);
											await utils.vault.list.invalidate();
										})
										.catch(fail);
								}}
							>
								<Button
									variant="ghost"
									size="icon"
									className="text-muted-foreground hover:text-destructive"
									aria-label={`Delete ${secret.name}`}
								>
									<Trash2 className="size-4" />
								</Button>
							</DialogAction>
						)}
					</div>
				</>
			}
		>
			<div className="flex min-w-0 items-center gap-2">
				<code className="truncate font-mono text-[13px] font-medium">
					{secret.name}
				</code>
				<SecretStatusBadge status={secret.status} />
				{secret.unused && <Badge variant="outline">Unused</Badge>}
			</div>
			<p className="line-clamp-2 text-[13px] text-muted-foreground">
				{secret.description || "No description"}
			</p>
			<p className="text-xs text-muted-foreground">{usageLine(secret)}</p>
			{lifecycle && (
				<div className="flex flex-wrap items-center gap-2">
					<p className="text-xs text-muted-foreground">{lifecycle}</p>
					{NEEDS_ROTATION.has(secret.status) && <MarkRotated secret={secret} />}
				</div>
			)}
		</Tile>
	);
};

const FILTERS = [
	["all", "All"],
	["attention", "Needs attention"],
	["unused", "Unused"],
] as const;
type Filter = (typeof FILTERS)[number][0];

const TurnOn = () => {
	const utils = api.useUtils();
	const setEnabled = api.vault.setEnabled.useMutation();
	return (
		<Tile
			span={12}
			title={
				<span className="flex items-center gap-2">
					Vault
					<Badge variant="outline">off</Badge>
				</span>
			}
			description="Turning it on creates a master key on this server. Download the recovery kit afterwards and keep it elsewhere."
			bodyClassName="pb-1"
			actions={
				<Button
					size="sm"
					isLoading={setEnabled.isPending}
					onClick={async () => {
						await setEnabled
							.mutateAsync({ enabled: true })
							.then(async () => {
								toast.success("Vault ready. Download the recovery kit next.");
								await utils.vault.invalidate();
							})
							.catch(fail);
					}}
				>
					Turn on
				</Button>
			}
		/>
	);
};

/** The secrets tab: counts, then every secret the caller can reach. */
export const VaultSecrets = () => {
	const { data: me } = api.user.get.useQuery();
	const { data: status } = api.vault.status.useQuery();
	const isOwner = me?.role === "owner";
	const isAdmin = isOwner || me?.role === "admin";
	const { data: secrets } = api.vault.list.useQuery(undefined, {
		enabled: !!status?.enabled,
	});
	const [query, setQuery] = useState("");
	const [filter, setFilter] = useState<Filter>("all");

	if (!status) {
		return (
			<Bento>
				<TileSkeleton span={3} lines={1} />
				<TileSkeleton span={3} lines={1} />
				<TileSkeleton span={3} lines={1} />
				<TileSkeleton span={3} lines={1} />
			</Bento>
		);
	}

	if (!status.enabled) {
		return (
			<Bento>
				{isOwner ? (
					<TurnOn />
				) : (
					<EmptyState
						icon={Lock}
						title="The vault is off"
						description="Ask the organization owner to turn it on."
						className="col-span-full"
					/>
				)}
			</Bento>
		);
	}

	const attention = secrets?.filter((s) => s.status !== "ok") ?? [];
	const expiring =
		secrets?.filter((s) => s.status === "expired" || s.status === "expiring")
			.length ?? 0;
	const rotation =
		secrets?.filter(
			(s) => s.status === "rotation-due" || s.status === "rotation-overdue",
		).length ?? 0;
	const unused = secrets?.filter((s) => s.unused).length ?? 0;
	const needle = query.trim().toUpperCase();
	const shown = (secrets ?? []).filter(
		(secret) =>
			(filter === "all" ||
				(filter === "attention" && secret.status !== "ok") ||
				(filter === "unused" && secret.unused)) &&
			(!needle ||
				secret.name.includes(needle) ||
				secret.description.toUpperCase().includes(needle)),
	);

	return (
		<div className="flex flex-col gap-6">
			{status.enabled && !status.keyReady && (
				<AlertBlock type="error">
					The master key is missing from this server. Restore it from your
					recovery kit under Settings; until then, deploys that use a secret
					will fail.
				</AlertBlock>
			)}
			<Bento>
				<StatTile
					label="Secrets"
					value={secrets?.length ?? "–"}
					hint={
						secrets
							? `${secrets.filter((s) => s.referenceCount > 0).length} referenced`
							: undefined
					}
				/>
				<StatTile
					label="Expiring soon"
					value={
						<span className={expiring ? "text-status-failed" : undefined}>
							{secrets ? expiring : "–"}
						</span>
					}
					hint="Expired, or within the notice period"
				/>
				<StatTile
					label="Rotation due"
					value={
						<span className={rotation ? "text-status-failed" : undefined}>
							{secrets ? rotation : "–"}
						</span>
					}
					hint={attention.length ? "Mark rotated once done" : "Nothing due"}
				/>
				<StatTile
					label="Unused"
					value={secrets ? unused : "–"}
					hint="Not referenced, not read in 30 days"
				/>
			</Bento>

			{!secrets ? (
				<Bento>
					<TileSkeleton span={4} lines={2} />
					<TileSkeleton span={4} lines={2} />
					<TileSkeleton span={4} lines={2} />
				</Bento>
			) : secrets.length === 0 ? (
				<EmptyState
					icon={KeyRound}
					title="No secrets yet"
					description="Add a secret, then pick it from Vault secret in any environment editor."
					action={<CreateSecret canUseOrganization={!!isAdmin} />}
				/>
			) : (
				<div className="flex flex-col gap-4">
					<div className="flex flex-col gap-2 sm:flex-row sm:items-center">
						<div className="relative sm:w-72">
							<Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
							<Input
								value={query}
								placeholder="Find a secret"
								className="pl-8"
								onChange={(e) => setQuery(e.target.value)}
							/>
						</div>
						<div className="flex flex-wrap gap-1">
							{FILTERS.map(([value, label]) => (
								<Button
									key={value}
									size="sm"
									variant={filter === value ? "secondary" : "ghost"}
									onClick={() => setFilter(value)}
								>
									{label}
								</Button>
							))}
						</div>
					</div>
					{shown.length === 0 ? (
						<EmptyState
							icon={Search}
							title="Nothing matches"
							description="Try another name or filter."
						/>
					) : (
						<Bento>
							{shown.map((secret) => (
								<SecretTile
									key={secret.id}
									secret={secret}
									canReveal={status.canReveal}
									isAdmin={!!isAdmin}
								/>
							))}
						</Bento>
					)}
				</div>
			)}
		</div>
	);
};

/** Master key, credential encryption and reminders. */
export const VaultSettingsTab = () => {
	const { data: me } = api.user.get.useQuery();
	const { data: status } = api.vault.status.useQuery();
	const rotate = api.vault.rotateKey.useMutation();
	const isOwner = me?.role === "owner";
	const isAdmin = isOwner || me?.role === "admin";
	if (!status) {
		return (
			<Bento>
				<TileSkeleton span={6} lines={2} />
				<TileSkeleton span={6} lines={2} />
			</Bento>
		);
	}
	return (
		<Bento>
			{isOwner && status.enabled && (
				<Tile
					span={6}
					title={
						<span className="flex items-center gap-2">
							Master key
							<Badge variant={status.keyReady ? "green" : "red"}>
								{status.keyReady ? "ready" : "missing"}
							</Badge>
						</span>
					}
					description="Kept on this server. Keep the recovery kit somewhere else."
					bodyClassName="pb-1"
					footer={
						<>
							<RecoveryKit />
							<RestoreKit />
							<Button
								variant="ghost"
								isLoading={rotate.isPending}
								onClick={async () => {
									await rotate
										.mutateAsync()
										.then((r) =>
											toast.success(
												`Rotated; ${r.rewrapped} value(s) rewrapped`,
											),
										)
										.catch(fail);
								}}
							>
								Rotate key
							</Button>
						</>
					}
				/>
			)}
			{isOwner && <CredentialEncryption span={6} />}
			{isOwner && <EncryptionKeyRotation span={6} />}
			{isOwner && <BucketCopy span={6} />}
			{isAdmin && status.enabled && <ReminderSettings span={6} />}
			{!isAdmin && (
				<EmptyState
					icon={Lock}
					title="Nothing to set here"
					description="Admins manage the master key and reminders."
					className="col-span-full"
				/>
			)}
		</Bento>
	);
};
