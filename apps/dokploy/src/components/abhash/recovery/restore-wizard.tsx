import { Link } from "@tanstack/react-router";
import { format, formatDistanceToNow } from "date-fns";
import { ArrowLeft, Check, LockKeyhole } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
	AuthHeading,
	AuthLinks,
	OnboardingLayout,
} from "~/components/layouts/onboarding-layout";
import { AlertBlock } from "~/components/shared/alert-block";
import { Button } from "~/components/ui/button";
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
import { cn } from "~/lib/utils";
import { api, type RouterOutputs } from "~/utils/api";
import { StepArt } from "./step-art";

type Bucket = {
	provider: string | null;
	endpoint: string;
	region: string;
	bucket: string;
	accessKey: string;
	secretAccessKey: string;
};

type Backup = RouterOutputs["recovery"]["listBackups"]["backups"][number];
type Checked = RouterOutputs["recovery"]["checkKey"];

const PROVIDERS = [
	{ key: "Cloudflare", name: "Cloudflare R2" },
	{ key: "AWS", name: "Amazon S3" },
	{ key: "Minio", name: "MinIO" },
	{ key: "Other", name: "Other S3-compatible" },
];

const STEPS = [
	{
		title: "Connect your backup bucket",
		description:
			"The bucket your Dokploy backups go to. New access keys work fine.",
		caption: "Fill in the bucket, then Connect.",
	},
	{
		title: "Pick a backup",
		description: "Newest first. The one from before things went wrong.",
		caption: "Click the backup you want back.",
	},
	{
		title: "Paste your master key",
		description:
			"The key you saved in your password manager when you set up recovery.",
		caption: "Copy the key from your password manager, paste it here.",
	},
	{
		title: "Check what comes back",
		description: "This replaces everything on this server.",
		caption: "Your projects, services, servers and secrets.",
	},
	{
		title: "Restoring",
		description: "Keep this page open. It takes a few minutes.",
		caption: "Download, database, then the keys.",
	},
	{
		title: "Restored",
		description: "Sign in with an account from the backup.",
		caption: "Servers reconnect; redeploy what ran here.",
	},
];

// Milestones from the restore log, in order, to show honest progress.
const MILESTONES: [RegExp, number][] = [
	[/Opened the key bundle/, 5],
	[/Downloading backup/, 15],
	[/Extracting backup/, 35],
	[/Restoring filesystem/, 45],
	[/Starting database restore/, 60],
	[/Running database restore/, 70],
	[/Re-authenticating registries/, 85],
	[/Put back/, 100],
];

export const progressFrom = (lines: string[]) =>
	MILESTONES.reduce(
		(pct, [pattern, value]) =>
			lines.some((line) => pattern.test(line)) ? value : pct,
		0,
	);

const human = (bytes: number) => {
	if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
	if (bytes < 1024 ** 3) return `${Math.round(bytes / 1024 ** 2)} MB`;
	return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
};

const Dots = ({ step }: { step: number }) => (
	<ol
		className="flex items-center gap-1.5"
		aria-label={`Step ${step + 1} of 6`}
	>
		{STEPS.map((s, i) => (
			<li
				key={s.title}
				className={cn(
					"h-1 rounded-full transition-all duration-300",
					i === step ? "w-6 bg-primary" : "w-3",
					i < step && "bg-primary/50",
					i > step && "bg-muted-foreground/20",
				)}
			/>
		))}
	</ol>
);

export const RestoreWizard = () => {
	const [step, setStep] = useState(0);
	const [bucket, setBucket] = useState<Bucket>({
		provider: "Cloudflare",
		endpoint: "",
		region: "auto",
		bucket: "",
		accessKey: "",
		secretAccessKey: "",
	});
	const [backups, setBackups] = useState<Backup[]>([]);
	const [backupPath, setBackupPath] = useState("");
	const [identity, setIdentity] = useState("");
	const [checked, setChecked] = useState<Checked | null>(null);
	const [restoreId, setRestoreId] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);

	const list = api.recovery.listBackups.useMutation();
	const check = api.recovery.checkKey.useMutation();
	const restore = api.recovery.restore.useMutation();
	const progress = api.recovery.progress.useQuery(
		{ restoreId: restoreId ?? "" },
		{
			enabled: Boolean(restoreId) && step === 4,
			refetchInterval: 1500,
			// The database is replaced mid-restore; keep asking through the blip.
			retry: true,
		},
	);

	const run = progress.data;
	useEffect(() => {
		if (run?.status === "done") setStep(5);
		if (run?.status === "error") setError(run.error ?? "The restore failed");
	}, [run?.status, run?.error]);

	const logRef = useRef<HTMLPreElement>(null);
	useEffect(() => {
		logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
	}, [run?.lines.length]);

	const go = (next: number) => {
		setError(null);
		setStep(next);
	};

	const fail = (e: { message: string }) => setError(e.message);

	const set = (key: keyof Bucket) => (e: React.ChangeEvent<HTMLInputElement>) =>
		setBucket((b) => ({ ...b, [key]: e.target.value }));

	const selected = backups.find((b) => b.path === backupPath);
	const current = STEPS[step] ?? STEPS[0];
	const art = (
		<div className="flex w-full flex-col gap-4">
			<StepArt step={step} />
			<p className="text-[13px] text-muted-foreground">{current?.caption}</p>
		</div>
	);

	return (
		<OnboardingLayout leftPanel={art}>
			<div className="flex flex-col gap-3">
				<AuthHeading
					title={current?.title}
					description={current?.description}
				/>
				<Dots step={step} />
			</div>
			<StepArt step={step} className="lg:hidden" />
			{error && <AlertBlock type="error">{error}</AlertBlock>}

			{step === 0 && (
				<form
					className="flex flex-col gap-3"
					onSubmit={async (e) => {
						e.preventDefault();
						setError(null);
						await list
							.mutateAsync(bucket)
							.then((r) => {
								setBackups(r.backups);
								setBackupPath(r.backups[0]?.path ?? "");
								if (!r.backups.length) {
									setError(
										"No Dokploy backups in this bucket. Check the bucket name and that the keys can read it.",
									);
									return;
								}
								go(1);
							})
							.catch(fail);
					}}
				>
					<div className="flex flex-col gap-1.5">
						<Label htmlFor="restore-provider">Storage</Label>
						<Select
							value={bucket.provider ?? "Other"}
							onValueChange={(provider) =>
								setBucket((b) => ({ ...b, provider }))
							}
						>
							<SelectTrigger id="restore-provider">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{PROVIDERS.map((p) => (
									<SelectItem key={p.key} value={p.key}>
										{p.name}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
					<div className="flex flex-col gap-1.5">
						<Label htmlFor="restore-endpoint">Endpoint</Label>
						<Input
							id="restore-endpoint"
							placeholder="https://<account>.r2.cloudflarestorage.com"
							value={bucket.endpoint}
							onChange={set("endpoint")}
							required
						/>
					</div>
					<div className="grid grid-cols-[1fr_6rem] gap-3">
						<div className="flex flex-col gap-1.5">
							<Label htmlFor="restore-bucket">Bucket</Label>
							<Input
								id="restore-bucket"
								value={bucket.bucket}
								onChange={set("bucket")}
								required
							/>
						</div>
						<div className="flex flex-col gap-1.5">
							<Label htmlFor="restore-region">Region</Label>
							<Input
								id="restore-region"
								value={bucket.region}
								onChange={set("region")}
							/>
						</div>
					</div>
					<div className="flex flex-col gap-1.5">
						<Label htmlFor="restore-access">Access key ID</Label>
						<Input
							id="restore-access"
							autoComplete="off"
							value={bucket.accessKey}
							onChange={set("accessKey")}
							required
						/>
					</div>
					<div className="flex flex-col gap-1.5">
						<Label htmlFor="restore-secret">Secret access key</Label>
						<Input
							id="restore-secret"
							type="password"
							autoComplete="off"
							value={bucket.secretAccessKey}
							onChange={set("secretAccessKey")}
							required
						/>
					</div>
					<Button type="submit" className="w-full" isLoading={list.isPending}>
						Connect
					</Button>
				</form>
			)}

			{step === 1 && (
				<div className="flex flex-col gap-3">
					<fieldset className="flex max-h-80 flex-col gap-1.5 overflow-y-auto">
						<legend className="sr-only">Backups</legend>
						{backups.map((b) => (
							<label
								key={b.path}
								className={cn(
									"flex cursor-pointer items-center justify-between gap-3 rounded-lg border px-3 py-2.5 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
									b.path === backupPath
										? "border-primary/60 bg-primary/5"
										: "border-border/70 hover:border-border",
								)}
							>
								<input
									type="radio"
									name="backup"
									className="sr-only"
									checked={b.path === backupPath}
									onChange={() => setBackupPath(b.path)}
								/>
								<span className="flex min-w-0 flex-col">
									<span className="text-sm font-medium">
										{format(new Date(b.modifiedAt), "d MMM yyyy, HH:mm")}
									</span>
									<span className="text-xs text-muted-foreground">
										{formatDistanceToNow(new Date(b.modifiedAt), {
											addSuffix: true,
										})}{" "}
										· {human(b.size)}
									</span>
								</span>
								{b.sealed && (
									<span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
										<LockKeyhole className="size-3" />
										keys sealed
									</span>
								)}
							</label>
						))}
					</fieldset>
					{selected && !selected.sealed && (
						<p className="text-xs text-muted-foreground">
							This backup is older than recovery, so it uses the newest keys in
							the bucket. That works unless the keys were changed since.
						</p>
					)}
					<div className="flex gap-2">
						<Button variant="outline" onClick={() => go(0)}>
							<ArrowLeft className="size-4" />
							Back
						</Button>
						<Button
							className="flex-1"
							disabled={!backupPath}
							onClick={() => go(2)}
						>
							Use this backup
						</Button>
					</div>
				</div>
			)}

			{step === 2 && (
				<form
					className="flex flex-col gap-3"
					onSubmit={async (e) => {
						e.preventDefault();
						setError(null);
						await check
							.mutateAsync({ bucket, backupPath, identity })
							.then((r) => {
								setChecked(r);
								go(3);
							})
							.catch(fail);
					}}
				>
					<div className="flex flex-col gap-1.5">
						<Label htmlFor="restore-key">Master key</Label>
						<Textarea
							id="restore-key"
							className="font-mono text-xs"
							rows={3}
							spellCheck={false}
							autoComplete="off"
							placeholder="AGE-SECRET-KEY-1…"
							value={identity}
							onChange={(e) => setIdentity(e.target.value)}
							required
						/>
						<p className="text-xs text-muted-foreground">
							It stays on this server for the restore and is never saved.
						</p>
					</div>
					<div className="flex gap-2">
						<Button type="button" variant="outline" onClick={() => go(1)}>
							<ArrowLeft className="size-4" />
							Back
						</Button>
						<Button
							type="submit"
							className="flex-1"
							disabled={!identity.trim()}
							isLoading={check.isPending}
						>
							Check key
						</Button>
					</div>
				</form>
			)}

			{step === 3 && checked && (
				<div className="flex flex-col gap-4">
					<p className="inline-flex items-center gap-1.5 text-sm text-emerald-600 dark:text-emerald-400">
						<Check className="size-4" />
						Your key opens this backup.
					</p>
					{checked.summary ? (
						<dl className="grid grid-cols-2 gap-2">
							{(
								[
									["Projects", checked.summary.projects],
									["Services", checked.summary.services],
									["Servers", checked.summary.servers],
									["Secrets", checked.summary.secrets],
								] as const
							).map(([label, value]) => (
								<div
									key={label}
									className="rounded-lg border border-border/70 px-3 py-2"
								>
									<dt className="text-xs text-muted-foreground">{label}</dt>
									<dd className="text-xl font-semibold tabular-nums">
										{value}
									</dd>
								</div>
							))}
						</dl>
					) : (
						<p className="text-sm text-muted-foreground">
							This backup was made before recovery was set up, so there are no
							counts to show. Everything in it comes back.
						</p>
					)}
					<ul className="flex flex-col gap-1 text-xs text-muted-foreground">
						{selected && (
							<li>
								Backup from{" "}
								{format(new Date(selected.modifiedAt), "d MMM yyyy, HH:mm")}
								{checked.dokployUrl ? ` of ${checked.dokployUrl}` : ""}
							</li>
						)}
						{checked.has.vaultKeyring && <li>Vault secrets: readable</li>}
						{checked.has.databaseKeys && <li>Encrypted settings: readable</li>}
						{checked.has.authSecret && <li>Two-factor sign-in: kept</li>}
					</ul>
					<div className="flex gap-2">
						<Button variant="outline" onClick={() => go(2)}>
							<ArrowLeft className="size-4" />
							Back
						</Button>
						<Button
							variant="destructive"
							className="flex-1"
							isLoading={restore.isPending}
							onClick={async () => {
								setError(null);
								await restore
									.mutateAsync({ bucket, backupPath, identity })
									.then((r) => {
										setRestoreId(r.restoreId);
										go(4);
									})
									.catch(fail);
							}}
						>
							Replace this server with the backup
						</Button>
					</div>
				</div>
			)}

			{step === 4 && (
				<div className="flex flex-col gap-3">
					<div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
						<div
							className="h-full rounded-full bg-primary transition-[width] duration-700 ease-out"
							style={{
								width: `${Math.max(3, progressFrom(run?.lines ?? []))}%`,
							}}
						/>
					</div>
					<pre
						ref={logRef}
						className="max-h-56 overflow-y-auto rounded-lg border border-border/70 bg-muted/40 p-3 font-mono text-[11px] leading-5 text-muted-foreground"
					>
						{(run?.lines ?? ["Starting…"]).join("\n")}
					</pre>
					{run?.status === "error" && (
						<Button variant="outline" onClick={() => go(3)}>
							<ArrowLeft className="size-4" />
							Back
						</Button>
					)}
				</div>
			)}

			{step === 5 && (
				<div className="flex flex-col gap-4">
					<ul className="flex flex-col gap-3 text-sm">
						{[
							checked?.has.authSecret
								? "Sign in with an account from the backup. Two-factor codes work as before."
								: "Sign in with an account from the backup.",
							"Remote servers reconnect on their own. Check Servers if one stays offline.",
							"Apps that ran on this machine need a redeploy. Their data volumes are restored separately, from their own backups.",
							"Point your domain's DNS at this server if its IP address changed.",
						].map((line) => (
							<li key={line} className="flex gap-2.5">
								<Check className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
								<span>{line}</span>
							</li>
						))}
					</ul>
					<Button asChild className="w-full">
						<a href="/">Go to sign in</a>
					</Button>
				</div>
			)}

			{step < 4 && (
				<AuthLinks>
					<Link to="/">Cancel</Link>
				</AuthLinks>
			)}
		</OnboardingLayout>
	);
};
