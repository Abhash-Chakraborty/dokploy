import { SECRET_PR_GRANTS } from "@dokploy/server/services/abhash/github/app-grants";
import { formatDistanceToNow } from "date-fns";
import {
	Check,
	Copy,
	ExternalLink,
	GitPullRequest,
	KeyRound,
	Loader2,
	RotateCcw,
	ScanSearch,
	ShieldCheck,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { LinesSkeleton } from "~/components/dashboard/shared/service-skeletons";
import { Bento, EmptyState, StatTile } from "~/components/shared/layout";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "~/components/ui/card";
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
import { RadioGroup, RadioGroupItem } from "~/components/ui/radio-group";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "~/components/ui/table";
import { usePermissions } from "~/hooks/use-permissions";
import { api, type RouterOutputs } from "~/utils/api";

type ServiceType = "application" | "compose";
type Finding = RouterOutputs["hardcodedKeys"]["list"]["held"][number];

interface Props {
	serviceType: ServiceType;
	serviceId: string;
}

const NAME = /^[A-Z_][A-Z0-9_]{0,127}$/;

export const HardcodedKeysCard = ({ serviceType, serviceId }: Props) => {
	const { data: permissions } = usePermissions();
	const canMove = permissions?.envVars.write ?? false;
	const input = { serviceType, serviceId };
	const { data, isLoading, refetch } = api.hardcodedKeys.list.useQuery(input);
	const scan = api.hardcodedKeys.scanRepository.useMutation();
	const [moving, setMoving] = useState<Finding | null>(null);

	const findings = [...(data?.held ?? []), ...(data?.repo?.findings ?? [])];

	const runScan = () =>
		scan
			.mutateAsync(input)
			.then((result) => {
				toast.success(
					result.findings
						? `Found ${result.findings} hard-coded ${result.findings === 1 ? "key" : "keys"}`
						: "No hard-coded keys in the repository",
				);
				return refetch();
			})
			.catch((error: Error) => toast.error(error.message));

	return (
		<Card>
			<CardHeader className="flex w-full flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
				<div>
					<CardTitle>Hard-coded keys</CardTitle>
					<CardDescription>
						Passwords and API keys written straight into the compose file, build
						arguments, command or repository. Move each one into a variable so
						it isn't stored in plain text.
					</CardDescription>
				</div>
				{data?.canScanRepository && (
					<Button
						variant="outline"
						onClick={runScan}
						isLoading={scan.isPending}
					>
						<ScanSearch className="size-4" />
						{data.repo ? "Scan again" : "Scan repository"}
					</Button>
				)}
			</CardHeader>
			<CardContent className="flex flex-col gap-4 p-0">
				{isLoading || !data ? (
					<LinesSkeleton lines={4} />
				) : (
					<>
						<Bento>
							<StatTile
								label="Keys found"
								value={findings.length}
								hint={
									data.held.length
										? `${data.held.length} in settings Dokploy keeps`
										: "None in Dokploy settings"
								}
							/>
							<StatTile
								label="Files scanned"
								value={data.repo?.filesScanned ?? "—"}
								hint={
									data.repo
										? data.repo.truncated
											? "Large repo: the first 400 files"
											: data.repo.repository
										: "Repository not scanned yet"
								}
							/>
							<StatTile
								label="Last scan"
								value={
									data.repo
										? formatDistanceToNow(new Date(data.repo.scannedAt), {
												addSuffix: true,
											})
										: "Never"
								}
								hint={data.repo ? `Branch ${data.repo.branch}` : undefined}
								className="col-span-2 @3xl/bento:col-span-6 @5xl/bento:col-span-6"
							/>
						</Bento>
						{findings.length === 0 ? (
							<EmptyState
								icon={ShieldCheck}
								title={
									data.repo
										? "No hard-coded keys found"
										: "Nothing hard-coded in what Dokploy keeps"
								}
								description="Dokploy checks the compose file, build arguments and command for passwords and provider keys every time you open this tab."
								hints={[
									data.canScanRepository
										? "Scan the repository to check the code too. Binaries, lockfiles, node_modules and files over 1 MB are skipped."
										: "Repository scans work for services that deploy from a GitHub App repository.",
									"Each key found here can move into a variable or the Vault in one step.",
									"Keys that were in git stay in its history, so rotate them after moving.",
								]}
								action={
									data.canScanRepository && !data.repo ? (
										<Button
											variant="outline"
											onClick={runScan}
											isLoading={scan.isPending}
										>
											<ScanSearch className="size-4" />
											Scan repository
										</Button>
									) : undefined
								}
							/>
						) : (
							<Table>
								<TableHeader>
									<TableRow>
										<TableHead>File</TableHead>
										<TableHead className="w-16">Line</TableHead>
										<TableHead>Type</TableHead>
										<TableHead>Value</TableHead>
										<TableHead className="text-right" />
									</TableRow>
								</TableHeader>
								<TableBody>
									{findings.map((f) => (
										<TableRow key={f.id}>
											<TableCell className="max-w-[18rem] truncate font-mono text-[13px]">
												{f.path}
											</TableCell>
											<TableCell className="tabular-nums">{f.line}</TableCell>
											<TableCell>
												<Badge
													variant={f.kind === "repo" ? "orange" : "yellow"}
												>
													{f.ruleLabel}
												</Badge>
											</TableCell>
											<TableCell className="font-mono text-[13px] text-muted-foreground">
												{f.preview}
											</TableCell>
											<TableCell className="text-right">
												{canMove && (
													<Button
														size="sm"
														variant="outline"
														onClick={() => setMoving(f)}
													>
														{f.kind === "repo" ? (
															<GitPullRequest className="size-4" />
														) : (
															<KeyRound className="size-4" />
														)}
														{f.kind === "repo"
															? "Open a pull request"
															: "Move to variable"}
													</Button>
												)}
											</TableCell>
										</TableRow>
									))}
								</TableBody>
							</Table>
						)}
					</>
				)}
			</CardContent>
			{moving && (
				<MoveDialog
					finding={moving}
					serviceType={serviceType}
					serviceId={serviceId}
					vaultEnabled={data?.vaultEnabled ?? false}
					onClose={() => {
						setMoving(null);
						void refetch();
					}}
				/>
			)}
		</Card>
	);
};

const DiffBlock = ({ diff }: { diff: string }) => (
	<pre className="max-h-72 overflow-auto rounded-lg border border-border/60 bg-muted/40 p-3 font-mono text-xs leading-5">
		{diff
			.split("\n")
			.filter((line) => !line.startsWith("---") && !line.startsWith("+++"))
			.map((line, index) => (
				<div
					key={index}
					className={
						line.startsWith("+")
							? "text-emerald-600 dark:text-emerald-500"
							: line.startsWith("-")
								? "text-destructive"
								: line.startsWith("@@")
									? "text-muted-foreground/70"
									: "text-muted-foreground"
					}
				>
					{line || " "}
				</div>
			))}
	</pre>
);

const CopyText = ({ text }: { text: string }) => {
	const [copied, setCopied] = useState(false);
	return (
		<Button
			variant="outline"
			onClick={async () => {
				await navigator.clipboard.writeText(text);
				setCopied(true);
				setTimeout(() => setCopied(false), 1_500);
			}}
		>
			{copied ? <Check className="size-4" /> : <Copy className="size-4" />}
			{copied ? "Copied" : "Copy patch"}
		</Button>
	);
};

const RotateNote = ({ url, inGit }: { url: string | null; inGit: boolean }) => (
	<div className="flex items-start gap-3 rounded-lg border border-orange-500/30 bg-orange-500/5 px-3 py-2.5 text-[13px]">
		<RotateCcw className="mt-0.5 size-4 shrink-0 text-orange-600 dark:text-orange-500" />
		<div className="flex flex-col gap-1">
			<span className="font-medium">Rotate this key</span>
			<span className="text-muted-foreground">
				{inGit
					? "It stays in git history, so anyone with the repository can still read the old one."
					: "It was stored in plain text, so treat it as seen."}
			</span>
			{url && (
				<a
					href={url}
					target="_blank"
					rel="noreferrer"
					className="inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline"
				>
					Open the provider's key page
					<ExternalLink className="size-3.5" />
				</a>
			)}
		</div>
	</div>
);

const MoveDialog = ({
	finding,
	serviceType,
	serviceId,
	vaultEnabled,
	onClose,
}: {
	finding: Finding;
	serviceType: ServiceType;
	serviceId: string;
	vaultEnabled: boolean;
	onClose: () => void;
}) => {
	const isRepo = finding.kind === "repo";
	const [name, setName] = useState(finding.suggestedName);
	const [target, setTarget] = useState<"env" | "vault">(
		finding.targets.includes("env") ? "env" : "vault",
	);
	const base = { serviceType, serviceId, findingId: finding.id, name };
	const preview = api.hardcodedKeys.previewMove.useMutation();
	const apply = api.hardcodedKeys.applyMove.useMutation();
	const prPreview = api.hardcodedKeys.previewPullRequest.useMutation();
	const openPr = api.hardcodedKeys.openPullRequest.useMutation();
	const redeployApp = api.application.redeploy.useMutation();
	const redeployCompose = api.compose.redeploy.useMutation();
	const [done, setDone] = useState(false);

	const nameValid = NAME.test(name);
	const shown = isRepo ? prPreview.data : preview.data;
	const result = openPr.data;
	const busy =
		preview.isPending ||
		apply.isPending ||
		prPreview.isPending ||
		openPr.isPending;
	const missing = prPreview.data?.missingGrants ?? [];

	const loadPreview = () => {
		if (!nameValid) return;
		const run = isRepo
			? prPreview.mutateAsync(base)
			: preview.mutateAsync({ ...base, target });
		run.catch((error: Error) => toast.error(error.message));
	};

	const confirm = () => {
		const run = isRepo
			? openPr.mutateAsync(base).then((r) => {
					toast.success(
						r.pullRequest
							? `Opened pull request #${r.pullRequest.number}`
							: `${name} is in the env. Apply the patch by hand.`,
					);
				})
			: apply.mutateAsync({ ...base, target }).then(() => {
					toast.success(`Moved to ${name}`);
				});
		run
			.then(() => setDone(true))
			.catch((error: Error) => toast.error(error.message));
	};

	const redeploy = () => {
		const run =
			serviceType === "application"
				? redeployApp.mutateAsync({ applicationId: serviceId })
				: redeployCompose.mutateAsync({ composeId: serviceId });
		run
			.then(() => {
				toast.success("Redeploy started");
				onClose();
			})
			.catch((error: Error) => toast.error(error.message));
	};

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>
						{isRepo
							? "Read the key from the environment"
							: "Move to a variable"}
					</DialogTitle>
					<DialogDescription>
						{finding.ruleLabel} in{" "}
						<span className="font-mono">{finding.path}</span> on line{" "}
						{finding.line}: <span className="font-mono">{finding.preview}</span>
					</DialogDescription>
				</DialogHeader>

				{done ? (
					<div className="flex flex-col gap-3">
						{result?.pullRequest && (
							<a
								href={result.pullRequest.url}
								target="_blank"
								rel="noreferrer"
								className="inline-flex items-center gap-1.5 text-sm text-primary underline-offset-4 hover:underline"
							>
								<GitPullRequest className="size-4" />
								Pull request #{result.pullRequest.number}
								<ExternalLink className="size-3.5" />
							</a>
						)}
						{result?.patch && (
							<>
								<p className="text-[13px] text-muted-foreground">
									The GitHub App can't push yet, so here is the change to make
									by hand. The removed line is masked.
								</p>
								<DiffBlock diff={result.patch} />
							</>
						)}
						{!isRepo && (
							<p className="text-[13px] text-muted-foreground">
								The new value is saved. Redeploy so the running service picks it
								up.
							</p>
						)}
						{isRepo && (
							<p className="text-[13px] text-muted-foreground">
								{name} is set on this service. Redeploy after merging the pull
								request.
							</p>
						)}
						<RotateNote url={finding.rotateUrl} inGit={isRepo} />
					</div>
				) : (
					<div className="flex flex-col gap-4">
						<div className="grid gap-1.5">
							<Label htmlFor="hardcoded-key-name">Variable name</Label>
							<Input
								id="hardcoded-key-name"
								value={name}
								className="font-mono"
								onChange={(e) => {
									setName(e.target.value.toUpperCase());
									preview.reset();
									prPreview.reset();
								}}
							/>
							{!nameValid && (
								<p className="text-[13px] text-destructive">
									Capital letters, digits and underscores only.
								</p>
							)}
						</div>
						{!isRepo && (
							<RadioGroup
								value={target}
								onValueChange={(v) => {
									setTarget(v as "env" | "vault");
									preview.reset();
								}}
								className="grid gap-2 sm:grid-cols-2"
							>
								{finding.targets.includes("env") && (
									<Label className="flex cursor-pointer items-start gap-2 rounded-lg border border-border/70 p-3 font-normal">
										<RadioGroupItem value="env" className="mt-0.5" />
										<span className="flex flex-col gap-0.5">
											<span className="font-medium">Service environment</span>
											<span className="text-[13px] text-muted-foreground">
												Adds {name || "it"} to this service's env.
											</span>
										</span>
									</Label>
								)}
								<Label
									className={`flex cursor-pointer items-start gap-2 rounded-lg border border-border/70 p-3 font-normal ${vaultEnabled ? "" : "opacity-60"}`}
								>
									<RadioGroupItem
										value="vault"
										disabled={!vaultEnabled}
										className="mt-0.5"
									/>
									<span className="flex flex-col gap-0.5">
										<span className="font-medium">Store in Vault</span>
										<span className="text-[13px] text-muted-foreground">
											{vaultEnabled
												? "Creates a Vault secret and points to it."
												: "Turn the Vault on in settings to use this."}
										</span>
									</span>
								</Label>
							</RadioGroup>
						)}
						{shown ? (
							<div className="flex flex-col gap-2">
								<p className="text-sm font-medium">Changes</p>
								{shown.diff && <DiffBlock diff={shown.diff} />}
								{shown.envLine && (
									<p className="text-[13px] text-muted-foreground">
										Env gets{" "}
										<code className="font-mono text-foreground">
											{shown.envLine}
										</code>
									</p>
								)}
								{"note" in shown && shown.note && (
									<p className="text-[13px] text-muted-foreground">
										{shown.note}
									</p>
								)}
								{isRepo && missing.length > 0 && (
									<div className="flex flex-col gap-1.5 rounded-lg border border-border/60 px-3 py-2.5 text-[13px]">
										<span className="font-medium">
											The GitHub App can't open pull requests yet
										</span>
										<ul className="flex flex-col gap-1">
											{SECRET_PR_GRANTS.filter((g) =>
												missing.includes(g.permission),
											).map((g) => (
												<li
													key={g.permission}
													className="flex flex-wrap gap-x-1.5"
												>
													<span className="font-medium">
														{g.label} (read and write)
													</span>
													<span className="text-muted-foreground">{g.why}</span>
												</li>
											))}
										</ul>
										<span className="text-muted-foreground">
											Add these on the app's GitHub settings page, then accept
											the change on the installation. Until then you get the
											patch to apply yourself.
										</span>
									</div>
								)}
							</div>
						) : (
							<p className="text-[13px] text-muted-foreground">
								{isRepo
									? "Dokploy sets the variable on this service first, then opens a pull request that reads it from the environment."
									: "Check the change before anything is saved."}
							</p>
						)}
					</div>
				)}

				<DialogFooter>
					{done ? (
						<>
							{result?.patch && <CopyText text={result.patch} />}
							<Button variant="outline" onClick={onClose}>
								Close
							</Button>
							<Button
								onClick={redeploy}
								isLoading={redeployApp.isPending || redeployCompose.isPending}
							>
								Redeploy now
							</Button>
						</>
					) : shown ? (
						<>
							<Button variant="outline" onClick={loadPreview} disabled={busy}>
								Refresh preview
							</Button>
							<Button onClick={confirm} disabled={!nameValid || busy}>
								{busy && <Loader2 className="size-4 animate-spin" />}
								{isRepo
									? missing.length
										? "Set variable and show patch"
										: "Open pull request"
									: "Apply"}
							</Button>
						</>
					) : (
						<Button onClick={loadPreview} disabled={!nameValid || busy}>
							{busy && <Loader2 className="size-4 animate-spin" />}
							Show changes
						</Button>
					)}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};
