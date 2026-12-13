import {
	CheckCircle2,
	FileCode2,
	GitBranch,
	GitCompare,
	History,
	RotateCcw,
	Save,
	Wand2,
} from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertBlock } from "~/components/shared/alert-block";
import { CodeEditor } from "~/components/shared/code-editor";
import { EmptyState, SPAN, Tile } from "~/components/shared/layout";
import { ScrollList } from "~/components/shared/scroll-list";
import { ListSkeleton, TileSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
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
import { cn } from "~/lib/utils";
import { api, type RouterOutputs } from "~/utils/api";
import {
	ago,
	type DiffRow,
	DiffView,
	fail,
	type Overview,
	SOURCE_LABEL,
	useNetworkScope,
	useScopedMutation,
} from "./network-shared";

type Preview = RouterOutputs["secureNetwork"]["previewPolicy"];

const hasComments = (text: string) => {
	let inString = false;
	for (let i = 0; i < text.length; i++) {
		const char = text[i];
		if (inString) {
			if (char === "\\") i++;
			else if (char === '"') inString = false;
		} else if (char === '"') inString = true;
		else if (char === "/" && (text[i + 1] === "/" || text[i + 1] === "*"))
			return true;
	}
	return false;
};

const fileName = (format: string) =>
	format === "network-json" ? "network.json" : "policy.hujson";

const RepoLink = ({ overview }: { overview: Overview }) => {
	const utils = api.useUtils();
	const scope = useNetworkScope();
	const accounts = api.secureNetwork.githubAccounts.useQuery();
	const link = overview.provider.policyRepo;
	const [githubId, setGithubId] = useState(link?.githubId ?? "");
	const [repo, setRepo] = useState(link ? `${link.owner}/${link.repo}` : "");
	const [branch, setBranch] = useState(link?.branch ?? "main");
	const [path, setPath] = useState(
		link?.path ??
			(overview.provider.kind === "netbird"
				? "network/network.json"
				: "network/policy.hujson"),
	);
	const [pullRequests, setPullRequests] = useState(link?.pullRequests ?? true);
	const save = api.secureNetwork.setRepoLink.useMutation({
		onSuccess: async (_, input) => {
			toast.success(input ? "Linked" : "Unlinked");
			await utils.secureNetwork.overview.invalidate();
		},
		onError: fail,
	});
	const unlink = api.secureNetwork.unlinkRepo.useMutation({
		onSuccess: async () => {
			toast.success("Unlinked");
			await utils.secureNetwork.overview.invalidate();
		},
		onError: fail,
	});
	const [owner = "", name = ""] = repo.split("/");
	return (
		<Tile
			title="Keep it in a repository"
			description="A push that changes the file applies it. Changes made here or in the provider's dashboard come back as a pull request."
			footer={
				<>
					<Button
						size="sm"
						disabled={!githubId || !owner || !name || !branch || !path}
						isLoading={save.isPending}
						onClick={() =>
							save.mutate({
								...scope,
								githubId,
								owner: owner.trim(),
								repo: name.trim(),
								branch: branch.trim(),
								path: path.trim(),
								pullRequests,
							})
						}
					>
						<GitBranch className="size-4" />
						{link ? "Save link" : "Link file"}
					</Button>
					{link && (
						<Button
							size="sm"
							variant="ghost"
							isLoading={unlink.isPending}
							onClick={() => (scope ? unlink.mutate(scope) : save.mutate(null))}
						>
							Unlink
						</Button>
					)}
				</>
			}
		>
			{accounts.isPending ? (
				<ListSkeleton rowHeight={40} columns={1} />
			) : (accounts.data ?? []).length === 0 ? (
				<EmptyState
					icon={GitBranch}
					title="No GitHub app connected"
					description="Connect GitHub under Git providers first; Dokploy reads the file and opens pull requests through it."
				/>
			) : (
				<div className="grid gap-3 @md/bento:grid-cols-2">
					<div className="flex flex-col gap-1.5">
						<Label>GitHub</Label>
						<Select value={githubId} onValueChange={setGithubId}>
							<SelectTrigger>
								<SelectValue placeholder="Pick an account" />
							</SelectTrigger>
							<SelectContent>
								{accounts.data?.map((account) => (
									<SelectItem key={account.githubId} value={account.githubId}>
										{account.name}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
					<div className="flex flex-col gap-1.5">
						<Label htmlFor="repo-name">Repository</Label>
						<Input
							id="repo-name"
							value={repo}
							placeholder="acme/infra"
							onChange={(event) => setRepo(event.target.value)}
						/>
					</div>
					<div className="flex flex-col gap-1.5">
						<Label htmlFor="repo-branch">Branch</Label>
						<Input
							id="repo-branch"
							value={branch}
							onChange={(event) => setBranch(event.target.value)}
						/>
					</div>
					<div className="flex flex-col gap-1.5">
						<Label htmlFor="repo-path">File</Label>
						<Input
							id="repo-path"
							value={path}
							className="font-mono text-xs"
							onChange={(event) => setPath(event.target.value)}
						/>
					</div>
					<Label className="font-normal col-span-full flex items-center justify-between gap-3 text-sm">
						<span>
							Open pull requests for outside changes
							<span className="block text-xs text-muted-foreground">
								Keeps the file in step when someone edits the network elsewhere.
							</span>
						</span>
						<Switch checked={pullRequests} onCheckedChange={setPullRequests} />
					</Label>
				</div>
			)}
		</Tile>
	);
};

export const PolicyTab = ({
	overview,
	focusLines,
	restore,
	onRestored,
}: {
	overview: Overview;
	focusLines: { from: number; to: number } | null;
	restore: { content: string; label: string } | null;
	onRestored: () => void;
}) => {
	const utils = api.useUtils();
	const policy = api.secureNetwork.policy.useQuery(useNetworkScope(), {
		refetchOnWindowFocus: false,
	});
	const [draft, setDraft] = useState<string | null>(null);
	const [base, setBase] = useState<{ content: string; version: string } | null>(
		null,
	);
	const [preview, setPreview] = useState<Preview | null>(null);
	const [conflict, setConflict] = useState(false);
	const [theirs, setTheirs] = useState<DiffRow[] | null>(null);
	const [confirm, setConfirm] = useState(false);
	const [note, setNote] = useState("");

	useEffect(() => {
		if (policy.data && !base) {
			setBase({ content: policy.data.content, version: policy.data.version });
			setDraft(policy.data.content);
		}
	}, [policy.data, base]);

	useEffect(() => {
		if (restore && base) {
			setDraft(restore.content);
			setPreview(null);
			setNote(`Restore ${restore.label}`);
			onRestored();
			toast.info("Loaded into the editor. Check it, then apply.");
		}
	}, [restore, base, onRestored]);

	const check = useScopedMutation(
		api.secureNetwork.previewPolicy.useMutation({ onError: fail }),
	);
	const apply = useScopedMutation(
		api.secureNetwork.applyPolicy.useMutation({
			onSuccess: async (result) => {
				toast.success(
					result.changes.length
						? `Applied: ${result.changes.length} change${result.changes.length === 1 ? "" : "s"}`
						: "Applied",
				);
				setConfirm(false);
				setPreview(null);
				setNote("");
				setBase(null);
				await utils.secureNetwork.invalidate();
			},
			onError: (error) => {
				setConfirm(false);
				if (error.data?.code === "CONFLICT") setConflict(true);
				else fail(error);
			},
		}),
	);

	if (policy.isPending || draft === null || !base) {
		return (
			<>
				<TileSkeleton span={7} lines={10} />
				<TileSkeleton span={5} lines={5} />
			</>
		);
	}
	if (policy.error) {
		return (
			<Tile span={12}>
				<AlertBlock type="error">{policy.error.message}</AlertBlock>
			</Tile>
		);
	}
	const doc = policy.data;
	const readOnly = !!doc.readOnly;
	const dirty = draft !== base.content;

	const validate = async () => {
		const result = await check.mutateAsync({
			content: draft,
			version: base.version,
		});
		setPreview(result);
		setConflict(result.stale);
		return result;
	};

	const reload = async () => {
		setBase(null);
		setDraft(null);
		setPreview(null);
		setConflict(false);
		setTheirs(null);
		await utils.secureNetwork.policy.invalidate();
	};

	const seeTheirs = async () => {
		const result = await check.mutateAsync({
			content: base.content,
			version: "",
		});
		setTheirs(
			result.diff.map((row) => ({
				...row,
				kind: row.kind === "add" ? "del" : row.kind === "del" ? "add" : "same",
			})),
		);
	};

	return (
		<>
			<Tile
				span={7}
				title={
					<span className="flex items-center gap-2">
						<FileCode2 className="size-4 text-muted-foreground" />
						<span className="font-mono text-sm">{fileName(doc.format)}</span>
						{dirty && <Badge variant="yellow">edited</Badge>}
						{readOnly && <Badge variant="outline">read-only</Badge>}
					</span>
				}
				description={
					doc.format === "network-json"
						? "NetBird has no policy file, so Dokploy writes one from its groups, policies, routes, nameservers and device checks. Applying it makes the API calls listed in the check."
						: "The policy file as the provider stores it, comments and all."
				}
				actions={
					<div className="flex items-center gap-1">
						<Button
							variant="ghost"
							size="sm"
							disabled={readOnly}
							onClick={() => {
								if (doc.format === "hujson" && hasComments(draft)) {
									toast.error(
										"Formatting would drop the comments in this file",
									);
									return;
								}
								try {
									setDraft(`${JSON.stringify(JSON.parse(draft), null, 2)}\n`);
								} catch (error) {
									toast.error(
										error instanceof Error ? error.message : String(error),
									);
								}
							}}
						>
							<Wand2 className="size-4" />
							Format
						</Button>
						<Button variant="ghost" size="sm" onClick={() => void reload()}>
							<RotateCcw className="size-4" />
							Reload
						</Button>
					</div>
				}
				footer={
					<>
						<Button
							variant="outline"
							size="sm"
							isLoading={check.isPending && !confirm}
							onClick={() => void validate()}
						>
							<CheckCircle2 className="size-4" />
							Check
						</Button>
						<Button
							size="sm"
							disabled={readOnly || !dirty}
							isLoading={check.isPending && confirm}
							onClick={async () => {
								const result = await validate();
								if (!result.stale && result.problems.length === 0)
									setConfirm(true);
							}}
						>
							<Save className="size-4" />
							Apply
						</Button>
						<span className="ml-auto text-xs text-muted-foreground">
							Ctrl+Enter checks
						</span>
					</>
				}
			>
				{readOnly && <AlertBlock type="info">{doc.readOnly}</AlertBlock>}
				{conflict && (
					<AlertBlock type="warning">
						<div className="flex flex-col gap-2">
							<span>
								Someone changed it since you opened it. Reload to start from
								their version, or look at their change first.
							</span>
							<span className="flex gap-2">
								<Button
									size="sm"
									variant="outline"
									onClick={() => void reload()}
								>
									Reload
								</Button>
								<Button
									size="sm"
									variant="ghost"
									isLoading={check.isPending}
									onClick={() => void seeTheirs()}
								>
									See their change
								</Button>
							</span>
						</div>
					</AlertBlock>
				)}
				{theirs && (
					<DiffView rows={theirs} empty="Their change is the same as yours" />
				)}
				<div
					onKeyDown={(event) => {
						if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
							event.preventDefault();
							void validate();
						}
					}}
				>
					<CodeEditor
						language="json"
						value={draft}
						readOnly={readOnly}
						onChange={(value) => {
							setDraft(value);
							setPreview(null);
						}}
						minHeight="22rem"
						maxHeight="30rem"
						wrapperClassName="rounded-lg border border-border/70"
					/>
				</div>
				{focusLines && (
					<p className="text-xs text-muted-foreground">
						The rule you picked is on lines {focusLines.from}–{focusLines.to}.
					</p>
				)}
			</Tile>

			<div
				className={cn("flex min-w-0 flex-col gap-3 @lg/bento:gap-4", SPAN[5])}
			>
				<Tile
					title="Before you apply"
					description="What Dokploy checks, and what would change."
				>
					<ul className="flex flex-col gap-2 text-sm">
						<li className="flex items-start gap-2.5">
							<Badge variant="blue">Dokploy</Badge>
							<span className="min-w-0 text-muted-foreground">
								{doc.owned.length
									? `Lines ${doc.owned.map((range) => (range.from === range.to ? range.from : `${range.from}–${range.to}`)).join(", ")} belong to Dokploy. Edits to them are refused; change them in the secure network settings.`
									: `Entries named ${doc.prefix}-… belong to Dokploy once it adds them; edits to them are refused.`}
							</span>
						</li>
						<li className="flex items-start gap-2.5 text-muted-foreground">
							<CheckCircle2 className="mt-0.5 size-4 shrink-0" />
							Dokploy refuses a file that removes its SSH path from the control
							machine to your servers on port {overview.provider.sshPort}.
						</li>
					</ul>
					{preview && (
						<div className="flex flex-col gap-3">
							{preview.problems.length > 0 ? (
								<AlertBlock type="error">
									<ul className="flex list-disc flex-col gap-1 pl-4">
										{preview.problems.map((problem) => (
											<li key={problem}>{problem}</li>
										))}
									</ul>
								</AlertBlock>
							) : (
								<AlertBlock type="success">
									{preview.stale
										? "Valid, but the provider's copy changed since you opened it."
										: "Valid. Nothing here touches Dokploy's entries."}
								</AlertBlock>
							)}
							{preview.changes.length > 0 && (
								<ul className="flex flex-col gap-1 text-xs">
									{preview.changes.map((change) => (
										<li
											key={change}
											className="font-mono text-muted-foreground"
										>
											{change}
										</li>
									))}
								</ul>
							)}
							<DiffView
								rows={preview.diff}
								empty="Same as what the network runs now"
							/>
						</div>
					)}
					{!preview && (
						<EmptyState
							icon={GitCompare}
							title="Check to see the difference"
							description="Check validates the file and shows each line that would change."
							className="border-0 px-0 py-1"
						/>
					)}
				</Tile>

				<RepoLink overview={overview} />
			</div>

			<Dialog open={confirm} onOpenChange={setConfirm}>
				<DialogContent className="sm:max-w-2xl">
					<DialogHeader>
						<DialogTitle>
							Apply this policy to {overview.provider.name}?
						</DialogTitle>
						<DialogDescription>
							Devices get the new rules within seconds. The version before it
							stays in History, so you can restore it.
						</DialogDescription>
					</DialogHeader>
					{preview && (
						<div className="flex flex-col gap-3">
							{preview.changes.length > 0 && (
								<ul className="flex flex-col gap-0.5 font-mono text-xs text-muted-foreground">
									{preview.changes.map((change) => (
										<li key={change}>{change}</li>
									))}
								</ul>
							)}
							<DiffView rows={preview.diff} />
						</div>
					)}
					<div className="flex flex-col gap-1.5">
						<Label htmlFor="apply-note">Note for the history</Label>
						<Input
							id="apply-note"
							value={note}
							placeholder="Let ops laptops reach the staging database"
							onChange={(event) => setNote(event.target.value)}
						/>
					</div>
					<DialogFooter>
						<Button variant="ghost" onClick={() => setConfirm(false)}>
							Cancel
						</Button>
						<Button
							isLoading={apply.isPending}
							onClick={() =>
								apply.mutate({
									content: draft,
									version: base.version,
									note: note.trim() || undefined,
								})
							}
						>
							Apply
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
};

export const HistoryTab = ({
	onRestore,
}: {
	onRestore: (version: { content: string; label: string }) => void;
}) => {
	const utils = api.useUtils();
	const { data, isPending, error } = api.secureNetwork.history.useQuery(
		useNetworkScope(),
	);
	const [shownId, setShownId] = useState<string | null>(null);
	const rows = data ?? [];
	const shownIndex = rows.findIndex((row) => row.id === shownId);
	const before = shownIndex >= 0 ? rows[shownIndex + 1] : undefined;
	const scope = useNetworkScope();
	const diff = api.secureNetwork.compareVersions.useQuery(
		{ ...scope, from: before?.id ?? "", to: shownId ?? "" },
		{ enabled: !!shownId && !!before },
	);
	const [loading, setLoading] = useState<string | null>(null);

	return (
		<>
			<Tile
				span={shownId ? 5 : 12}
				title="History"
				description="Every version Dokploy has seen. Changes made in the provider's dashboard are picked up every 5 minutes."
			>
				{error && <p className="text-sm text-destructive">{error.message}</p>}
				{isPending ? (
					<ListSkeleton columns={3} />
				) : !data?.length ? (
					<EmptyState
						icon={History}
						title="No versions yet"
						description="The first one is recorded within 5 minutes of turning the provider on, and on every apply."
					/>
				) : (
					<ScrollList maxHeight="34rem" label="Versions">
						<ul className="flex flex-col">
							{data.map((row, index) => (
								<li
									key={row.id}
									className={cn(
										"t-route group flex flex-wrap items-center gap-3 border-b border-border/50 py-2.5 last:border-b-0",
										shownId === row.id && "rounded-md bg-muted/40",
									)}
								>
									<div className="flex min-w-0 flex-1 flex-col">
										<span className="flex items-center gap-2 text-sm">
											<Badge
												variant={
													row.source === "dokploy"
														? "blue"
														: row.source === "repo"
															? "green"
															: "outline"
												}
											>
												{SOURCE_LABEL[row.source] ?? row.source}
											</Badge>
											<span className="truncate">
												{row.note ??
													(row.actor ? `By ${row.actor}` : "No note")}
											</span>
										</span>
										<span className="truncate text-xs text-muted-foreground">
											{ago(row.createdAt)}
											{row.actor && row.note ? ` · ${row.actor}` : ""}
											{` · ${row.hash}`}
										</span>
									</div>
									{index < data.length - 1 && (
										<Button
											variant={shownId === row.id ? "secondary" : "ghost"}
											size="sm"
											aria-pressed={shownId === row.id}
											onClick={() =>
												setShownId((current) =>
													current === row.id ? null : row.id,
												)
											}
										>
											<GitCompare className="size-4" />
											What changed
										</Button>
									)}
									<Button
										variant="ghost"
										size="sm"
										isLoading={loading === row.id}
										className="opacity-0 transition-opacity duration-100 group-focus-within:opacity-100 group-hover:opacity-100"
										onClick={async () => {
											setLoading(row.id);
											try {
												const version = await utils.secureNetwork.version.fetch(
													{
														...scope,
														id: row.id,
													},
												);
												onRestore({
													content: version.content,
													label: `the version from ${ago(row.createdAt)}`,
												});
											} catch (failure) {
												fail(failure as Error);
											} finally {
												setLoading(null);
											}
										}}
									>
										<RotateCcw className="size-4" />
										Restore this version
									</Button>
								</li>
							))}
						</ul>
					</ScrollList>
				)}
			</Tile>
			{shownId && (
				<Tile
					span={7}
					title="What changed"
					description={
						before
							? `From the version ${ago(before.createdAt)} to the one ${ago(rows[shownIndex]?.createdAt ?? before.createdAt)}. Red lines were removed, green lines added.`
							: "This is the first version Dokploy recorded."
					}
					actions={
						<Button variant="ghost" size="sm" onClick={() => setShownId(null)}>
							Close
						</Button>
					}
				>
					{diff.isPending ? (
						<ListSkeleton rowHeight={20} columns={1} />
					) : (
						<DiffView rows={diff.data ?? []} />
					)}
				</Tile>
			)}
		</>
	);
};
