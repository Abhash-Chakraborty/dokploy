import { formatDistanceToNow } from "date-fns";
import { Activity, MousePointer2, Wrench } from "lucide-react";
import { useState } from "react";
import { toolWords } from "~/components/assistant/message-parts";
import { EmptyState, Tile } from "~/components/shared/layout";
import { ListSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";

const STATUS_BADGE: Record<string, "default" | "red" | "orange" | "secondary"> =
	{
		done: "secondary",
		failed: "red",
		blocked: "orange",
	};

const targetOf = (args: Record<string, unknown>) => {
	for (const key of [
		"path",
		"target",
		"applicationId",
		"composeId",
		"serverId",
		"projectId",
		"name",
	]) {
		const value = args[key];
		if (typeof value === "string" && value) return value;
	}
	return null;
};

/** Every tool call and page action the assistant made, by whom and how it ended. */
export const AssistantActivity = () => {
	const [userId, setUserId] = useState("all");
	const { data: members } = api.user.all.useQuery();
	const { data, isLoading } = api.assistant.activity.useQuery({
		userId: userId === "all" ? undefined : userId,
		limit: 100,
	});
	const people = (members ?? []).filter(
		(entry) => !entry.user.email.endsWith("@agents.invalid"),
	);
	const rows = data ?? [];
	const stats = [
		{ label: "Tool calls", value: rows.filter((row) => !row.ui).length },
		{ label: "Page actions", value: rows.filter((row) => row.ui).length },
		{
			label: "Failed or not run",
			value: rows.filter((row) => row.status !== "done").length,
		},
	];

	return (
		<Tile
			span={12}
			title="Assistant activity"
			description="What the assistant did for each person, newest first. Values are masked."
			actions={
				<Select value={userId} onValueChange={setUserId}>
					<SelectTrigger
						size="sm"
						className="w-48"
						aria-label="Filter by person"
					>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value="all">Everyone</SelectItem>
						{people.map((entry) => (
							<SelectItem key={entry.userId} value={entry.userId}>
								{entry.user.email}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			}
		>
			<div className="grid grid-cols-3 gap-3">
				{stats.map((stat) => (
					<div
						key={stat.label}
						className="flex flex-col gap-0.5 rounded-lg border border-border/60 bg-muted/20 px-3 py-2"
					>
						<span className="truncate text-xs text-muted-foreground">
							{stat.label}
						</span>
						<span className="text-lg font-semibold tabular-nums">
							{isLoading ? "–" : stat.value}
						</span>
					</div>
				))}
			</div>
			{isLoading ? (
				<ListSkeleton rowHeight={48} columns={2} />
			) : rows.length === 0 ? (
				<EmptyState
					icon={Activity}
					title="Nothing yet"
					description="Tool calls, approvals and page actions show up here as people use the assistant."
					hints={[
						"Open the assistant with Ctrl+I on any page",
						"Ask it to deploy, read logs or show where something is",
						"Each step it takes lands here with the person and the result",
					]}
				/>
			) : (
				<ul className="flex max-h-[28rem] flex-col divide-y divide-border/50 overflow-y-auto">
					{rows.map((row) => {
						const target = targetOf(row.args);
						const Icon = row.ui ? MousePointer2 : Wrench;
						return (
							<li
								key={row.id}
								className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm"
							>
								<span
									className={cn(
										"grid size-7 shrink-0 place-items-center rounded-md",
										row.ui
											? "bg-violet-500/10 text-violet-500"
											: "bg-sky-500/10 text-sky-500",
									)}
								>
									<Icon className="size-3.5" />
								</span>
								<div className="flex min-w-0 flex-1 flex-col">
									<span className="truncate">
										{toolWords(row.tool.replace(/^assistant: /, ""))}
										{target && (
											<span className="ml-1.5 font-mono text-xs text-muted-foreground">
												{target}
											</span>
										)}
									</span>
									<span className="truncate text-xs text-muted-foreground">
										{row.userEmail} ·{" "}
										{formatDistanceToNow(new Date(row.createdAt), {
											addSuffix: true,
										})}
										{row.note ? ` · ${row.note}` : ""}
									</span>
								</div>
								{row.approved && <Badge variant="secondary">approved</Badge>}
								<Badge variant={STATUS_BADGE[row.status] ?? "secondary"}>
									{row.status === "done" ? "ran" : row.status || "ran"}
								</Badge>
							</li>
						);
					})}
				</ul>
			)}
		</Tile>
	);
};
