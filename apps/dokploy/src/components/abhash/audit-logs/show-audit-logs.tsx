import { formatDistanceToNow } from "date-fns";
import { Download, RefreshCw, ScrollText, Search } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { Bento, EmptyState, StatTile } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { ListSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Skeleton } from "~/components/ui/skeleton";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "~/components/ui/table";
import { api, type RouterOutputs } from "~/utils/api";

type Actor = RouterOutputs["auditLog"]["list"]["rows"][number]["actor"];

const actorDetail = (actor: Actor) => {
	if (actor.kind === "agent") {
		return actor.owner
			? `Agent of ${actor.owner.name}`
			: "Agent, owner no longer known";
	}
	if (actor.kind === "apiKey") return `Through API key "${actor.keyName}"`;
	if (actor.kind === "system") return "Automatic";
	return null;
};

// Every action the audit log actually records maps to one of the translucent
// variants; the grey fallback is for a type added later that nobody has
// classified yet.
const actionVariant = (action: string) => {
	if (["delete", "cancel", "stop", "suspend"].includes(action)) return "red";
	if (
		[
			"create",
			"deploy",
			"redeploy",
			"start",
			"run",
			"restore",
			"import",
			"reactivate",
		].includes(action)
	) {
		return "green";
	}
	if (["update", "move", "reload", "rebuild", "rotate"].includes(action))
		return "blue";
	if (["login", "logout", "reveal", "export", "download"].includes(action))
		return "orange";
	return "blank";
};

const formatMetadata = (metadata: string | null) => {
	if (!metadata) return "";

	try {
		return JSON.stringify(JSON.parse(metadata), null, 2);
	} catch {
		return metadata;
	}
};

export const ShowAbhashAuditLogs = () => {
	const [page, setPage] = useState(1);
	const [search, setSearch] = useState("");
	const [action, setAction] = useState("all");
	const [resourceType, setResourceType] = useState("all");
	const [userId, setUserId] = useState("all");
	const limit = 25;

	const queryInput = useMemo(
		() => ({
			page,
			limit,
			search: search || undefined,
			action,
			resourceType,
			userId: userId === "all" ? undefined : userId,
		}),
		[page, search, action, resourceType, userId],
	);

	const logs = api.auditLog.list.useQuery(queryInput, {
		placeholderData: (previous) => previous,
	});
	const summary = api.auditLog.summary.useQuery();
	const people = api.auditLog.people.useQuery();

	const exportCsv = () => {
		const rows = logs.data?.rows ?? [];
		const header = [
			"createdAt",
			"who",
			"agentOwner",
			"apiKey",
			"userEmail",
			"userRole",
			"action",
			"resourceType",
			"resourceId",
			"resourceName",
			"metadata",
		];
		const csv = [
			header.join(","),
			...rows.map((row) =>
				header
					.map((key) => {
						const value =
							key === "who"
								? row.actor.name
								: key === "agentOwner"
									? row.actor.owner?.email
									: key === "apiKey"
										? row.actor.keyName
										: row[key as keyof typeof row];
						return `"${String(value ?? "").replaceAll('"', '""')}"`;
					})
					.join(","),
			),
		].join("\n");

		const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
		const url = URL.createObjectURL(blob);
		const link = document.createElement("a");
		link.href = url;
		link.download = "abhash-audit-logs.csv";
		link.click();
		URL.revokeObjectURL(url);
	};

	const rows = logs.data?.rows ?? [];

	return (
		<PageContainer>
			<PageHeader
				title="Audit log"
				description="Who changed what in this organization, newest first."
				actions={
					<>
						<Button
							type="button"
							variant="outline"
							onClick={() => {
								void logs.refetch();
								void summary.refetch();
								void people.refetch();
							}}
						>
							<RefreshCw className="size-4" />
							Refresh
						</Button>
						<Button type="button" variant="outline" onClick={exportCsv}>
							<Download className="size-4" />
							Export CSV
						</Button>
					</>
				}
			/>

			<Bento>
				<StatTile
					label="Total events"
					value={
						summary.data ? (
							summary.data.total
						) : (
							<Skeleton className="my-1 h-6 w-12" />
						)
					}
				/>
				<StatTile
					label="Last 24 hours"
					value={
						summary.data ? (
							summary.data.last24Hours
						) : (
							<Skeleton className="my-1 h-6 w-12" />
						)
					}
				/>
				<StatTile
					label="Top action"
					value={
						!summary.data ? (
							<Skeleton className="my-1 h-6 w-20" />
						) : summary.data.actions[0]?.action ? (
							<span className="capitalize">
								{summary.data.actions[0].action}
							</span>
						) : (
							<span className="text-muted-foreground">None</span>
						)
					}
					hint={
						summary.data?.actions[0]
							? `${summary.data.actions[0].count} times`
							: undefined
					}
				/>
				<StatTile
					label="Matching filters"
					value={
						logs.data ? logs.data.total : <Skeleton className="my-1 h-6 w-12" />
					}
					hint={
						search ||
						action !== "all" ||
						resourceType !== "all" ||
						userId !== "all"
							? "Filtered"
							: "All events"
					}
				/>
			</Bento>

			<div className="flex flex-col gap-3">
				<div className="grid gap-2 lg:grid-cols-[minmax(0,1fr)_240px_160px_180px]">
					<div className="relative">
						<Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
						<Input
							className="pl-9"
							aria-label="Search the audit log"
							placeholder="Search resource, address, metadata..."
							value={search}
							onChange={(event) => {
								setPage(1);
								setSearch(event.target.value);
							}}
						/>
					</div>
					<Select
						value={userId}
						onValueChange={(value) => {
							setPage(1);
							setUserId(value);
						}}
					>
						<SelectTrigger aria-label="Person or agent">
							<SelectValue placeholder="Everyone" />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="all">Everyone</SelectItem>
							{(people.data ?? []).map((entry) => (
								<SelectItem key={entry.userId} value={entry.userId}>
									{entry.actor.kind === "agent"
										? `${entry.actor.name} (agent)`
										: entry.actor.name}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<Select
						value={action}
						onValueChange={(value) => {
							setPage(1);
							setAction(value);
						}}
					>
						<SelectTrigger aria-label="Action">
							<SelectValue placeholder="Action" />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="all">All actions</SelectItem>
							{(summary.data?.actions ?? []).map(({ action: item }) => (
								<SelectItem key={item} value={item}>
									{item}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<Select
						value={resourceType}
						onValueChange={(value) => {
							setPage(1);
							setResourceType(value);
						}}
					>
						<SelectTrigger aria-label="Resource">
							<SelectValue placeholder="Resource" />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="all">All resources</SelectItem>
							{(summary.data?.resources ?? []).map(({ resourceType: item }) => (
								<SelectItem key={item} value={item}>
									{item}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>

				{logs.isLoading ? (
					<ListSkeleton rowHeight={56} columns={4} />
				) : rows.length === 0 ? (
					<EmptyState
						icon={ScrollText}
						title="No audit events match these filters"
						description="Clear the search or pick all actions and resources to see everything."
					/>
				) : (
					<Table>
						<TableHeader>
							<TableRow className="hover:bg-transparent">
								<TableHead className="w-[150px] pl-0">Time</TableHead>
								<TableHead>Who</TableHead>
								<TableHead>Action</TableHead>
								<TableHead>Resource</TableHead>
								<TableHead className="w-full pr-0">Metadata</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{(() => {
								let lastDateLabel: string | null = null;
								const elements: ReactNode[] = [];
								for (const row of rows) {
									const dateLabel = new Date(row.createdAt).toLocaleDateString(
										undefined,
										{
											weekday: "short",
											year: "numeric",
											month: "short",
											day: "numeric",
										},
									);
									if (dateLabel !== lastDateLabel) {
										lastDateLabel = dateLabel;
										elements.push(
											<TableRow
												key={`group-${dateLabel}`}
												className="hover:bg-transparent"
											>
												<TableCell
													colSpan={5}
													className="pt-4 pb-1.5 pl-0 text-xs font-medium text-muted-foreground"
												>
													{dateLabel}
												</TableCell>
											</TableRow>,
										);
									}
									const metadata = formatMetadata(row.metadata);
									elements.push(
										<TableRow key={row.id} className="align-top">
											<TableCell className="pl-0 align-top text-[13px] text-muted-foreground">
												{formatDistanceToNow(new Date(row.createdAt), {
													addSuffix: true,
												})}
											</TableCell>
											<TableCell className="align-top">
												<div
													className="text-sm font-medium"
													title={row.actor.email ?? undefined}
												>
													{row.actor.name}
												</div>
												<div
													className="text-xs text-muted-foreground"
													title={row.actor.owner?.email}
												>
													{actorDetail(row.actor) ?? row.userRole}
												</div>
											</TableCell>
											<TableCell className="align-top">
												<Badge
													variant={actionVariant(row.action)}
													className="h-auto px-1.5 py-0.5 capitalize"
												>
													{row.action}
												</Badge>
											</TableCell>
											<TableCell className="align-top">
												<div className="text-sm font-medium">
													{row.resourceType}
												</div>
												<div className="max-w-[260px] truncate text-xs text-muted-foreground">
													{row.resourceName ||
														row.resourceId ||
														"No resource detail"}
												</div>
											</TableCell>
											<TableCell className="max-w-0 pr-0 align-top">
												{metadata ? (
													<details className="group min-w-0">
														<summary className="cursor-pointer truncate font-mono text-xs text-muted-foreground hover:text-foreground">
															{row.metadata}
														</summary>
														<pre className="mt-2 max-h-64 overflow-auto rounded-md bg-muted/50 p-2 font-mono text-xs whitespace-pre-wrap">
															{metadata}
														</pre>
													</details>
												) : (
													<span className="text-xs text-muted-foreground">
														No metadata recorded
													</span>
												)}
											</TableCell>
										</TableRow>,
									);
								}
								return elements;
							})()}
						</TableBody>
					</Table>
				)}
			</div>

			<div className="flex flex-col gap-2 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
				<div className="tabular-nums">
					Page {logs.data?.page ?? page} of {logs.data?.totalPages ?? 1} ·{" "}
					{logs.data?.total ?? 0} events
				</div>
				<div className="flex gap-2">
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={page <= 1 || logs.isFetching}
						onClick={() => setPage((current) => Math.max(1, current - 1))}
					>
						Previous
					</Button>
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={logs.isFetching || page >= (logs.data?.totalPages ?? 1)}
						onClick={() => setPage((current) => current + 1)}
					>
						Next
					</Button>
				</div>
			</div>
		</PageContainer>
	);
};
