import { ListFilter, Pencil, Plus, Send, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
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
import { Skeleton } from "~/components/ui/skeleton";
import { Switch } from "~/components/ui/switch";
import { api } from "~/utils/api";
import { describeEvents, EventPicker } from "./event-picker";

type Rule = {
	id: string;
	name: string;
	events: string[];
	projectIds: string[] | null;
	enabled: boolean;
};

type Draft = {
	name: string;
	events: string[];
	scope: "all" | "some";
	projectIds: string[];
};

const EMPTY: Draft = { name: "", events: [], scope: "all", projectIds: [] };

const RuleEditor = ({
	open,
	onOpenChange,
	notificationId,
	rule,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	notificationId: string;
	rule: Rule | null;
}) => {
	const utils = api.useUtils();
	const [draft, setDraft] = useState<Draft>(EMPTY);
	const [error, setError] = useState<string | null>(null);
	const { data: projects } = api.project.all.useQuery(undefined, {
		enabled: open,
	});

	useEffect(() => {
		if (!open) return;
		setError(null);
		setDraft(
			rule
				? {
						name: rule.name,
						events: rule.events,
						scope: rule.projectIds?.length ? "some" : "all",
						projectIds: rule.projectIds ?? [],
					}
				: EMPTY,
		);
	}, [open, rule]);

	const done = async (message: string) => {
		await utils.notificationRules.forChannel.invalidate({ notificationId });
		toast.success(message);
		onOpenChange(false);
	};
	const create = api.notificationRules.create.useMutation({
		onSuccess: () => done("Rule added"),
		onError: (e) => setError(e.message),
	});
	const update = api.notificationRules.update.useMutation({
		onSuccess: () => done("Rule saved"),
		onError: (e) => setError(e.message),
	});

	const save = () => {
		if (!draft.name.trim()) return setError("Give the rule a name");
		if (draft.events.length === 0) return setError("Pick at least one event");
		if (draft.scope === "some" && draft.projectIds.length === 0) {
			return setError("Pick at least one project");
		}
		const fields = {
			name: draft.name.trim(),
			events: draft.events,
			projectIds: draft.scope === "some" ? draft.projectIds : null,
		};
		if (rule) update.mutate({ ruleId: rule.id, ...fields });
		else create.mutate({ notificationId, ...fields });
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent
				className="sm:max-w-3xl"
				onKeyDown={(event) => {
					if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
						event.preventDefault();
						save();
					}
				}}
			>
				<DialogHeader>
					<DialogTitle>{rule ? "Edit rule" : "Add a rule"}</DialogTitle>
					<DialogDescription>
						Sends these events to the same channel, on top of what the channel
						already sends.
					</DialogDescription>
				</DialogHeader>
				<div className="flex max-h-[65vh] flex-col gap-5 overflow-y-auto pr-1">
					<div className="flex flex-col gap-2">
						<Label htmlFor="rule-name">Name</Label>
						<Input
							id="rule-name"
							autoFocus
							value={draft.name}
							placeholder="Security alerts"
							onChange={(e) => setDraft({ ...draft, name: e.target.value })}
						/>
					</div>
					<div className="flex flex-col gap-2">
						<Label>Events</Label>
						<EventPicker
							value={draft.events}
							onChange={(events) => setDraft({ ...draft, events })}
						/>
					</div>
					<div className="flex flex-col gap-3">
						<Label>Projects</Label>
						<p className="text-sm text-muted-foreground">
							Limits deploy, backup, CI and leaked key events. Server and
							account events always go through.
						</p>
						<RadioGroup
							value={draft.scope}
							onValueChange={(scope) =>
								setDraft({ ...draft, scope: scope as Draft["scope"] })
							}
							className="flex flex-row gap-6"
						>
							<div className="flex items-center gap-2">
								<RadioGroupItem value="all" id="rule-scope-all" />
								<Label
									htmlFor="rule-scope-all"
									className="cursor-pointer font-normal"
								>
									All projects
								</Label>
							</div>
							<div className="flex items-center gap-2">
								<RadioGroupItem value="some" id="rule-scope-some" />
								<Label
									htmlFor="rule-scope-some"
									className="cursor-pointer font-normal"
								>
									Only these
								</Label>
							</div>
						</RadioGroup>
						{draft.scope === "some" && (
							<div className="grid gap-2 sm:grid-cols-2 md:grid-cols-3">
								{projects?.map((project) => (
									<div
										key={project.projectId}
										className="flex items-center gap-2"
									>
										<Checkbox
											id={`rule-project-${project.projectId}`}
											checked={draft.projectIds.includes(project.projectId)}
											onCheckedChange={(checked) =>
												setDraft({
													...draft,
													projectIds: checked
														? [...draft.projectIds, project.projectId]
														: draft.projectIds.filter(
																(id) => id !== project.projectId,
															),
												})
											}
										/>
										<Label
											htmlFor={`rule-project-${project.projectId}`}
											className="cursor-pointer font-normal"
										>
											{project.name}
										</Label>
									</div>
								))}
								{projects?.length === 0 && (
									<p className="text-sm text-muted-foreground">
										No projects yet.
									</p>
								)}
							</div>
						)}
					</div>
					{error && <p className="text-sm text-destructive">{error}</p>}
				</div>
				<DialogFooter>
					<Button variant="outline" onClick={() => onOpenChange(false)}>
						Cancel
					</Button>
					<Button
						onClick={save}
						isLoading={create.isPending || update.isPending}
					>
						{rule ? "Save rule" : "Add rule"}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};

/** Extra rules for a channel that is already connected. */
export const ChannelRules = ({
	notificationId,
}: {
	notificationId: string;
}) => {
	const utils = api.useUtils();
	const { data, isPending } = api.notificationRules.forChannel.useQuery({
		notificationId,
	});
	const { data: projects } = api.project.all.useQuery();
	const [editing, setEditing] = useState<Rule | null>(null);
	const [editorOpen, setEditorOpen] = useState(false);
	const refresh = () =>
		utils.notificationRules.forChannel.invalidate({ notificationId });

	const update = api.notificationRules.update.useMutation({
		onSuccess: refresh,
		onError: (e) => toast.error(e.message),
	});
	const create = api.notificationRules.create.useMutation({
		onSuccess: refresh,
		onError: (e) => toast.error(e.message),
	});
	const remove = api.notificationRules.remove.useMutation({
		onError: (e) => toast.error(e.message),
	});
	const test = api.notificationRules.sendTest.useMutation({
		onSuccess: () => toast.success("Test sent"),
		onError: (e) => toast.error(e.message),
	});

	const projectNames = (ids: string[] | null) => {
		if (!ids?.length) return "All projects";
		const names = ids.map(
			(id) =>
				projects?.find((p) => p.projectId === id)?.name ?? "Removed project",
		);
		return names.length > 2
			? `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`
			: names.join(", ");
	};

	const deleteRule = async (rule: Rule) => {
		await remove.mutateAsync({ ruleId: rule.id });
		await refresh();
		toast.success(`Removed "${rule.name}"`, {
			action: {
				label: "Undo",
				onClick: () =>
					create.mutate({
						notificationId,
						name: rule.name,
						events: rule.events,
						projectIds: rule.projectIds,
						enabled: rule.enabled,
					}),
			},
		});
	};

	const openEditor = (rule: Rule | null) => {
		setEditing(rule);
		setEditorOpen(true);
	};

	return (
		<div className="flex flex-col gap-3">
			<div className="flex items-start justify-between gap-4">
				<div className="flex flex-col gap-1">
					<span className="text-base font-semibold leading-none tracking-tight">
						Rules
					</span>
					<p className="text-sm text-muted-foreground">
						More events for this same connection, each for its own projects.
					</p>
				</div>
				<Button
					type="button"
					variant="outline"
					size="sm"
					onClick={() => openEditor(null)}
				>
					<Plus className="size-4" />
					Add rule
				</Button>
			</div>
			{isPending ? (
				<div className="flex flex-col gap-2">
					{[0, 1].map((row) => (
						<div
							key={row}
							className="flex items-center gap-3 rounded-xl border px-3 py-3"
						>
							<Skeleton className="size-8 rounded-lg" />
							<div className="flex flex-1 flex-col gap-1.5">
								<Skeleton className="h-4 w-40" />
								<Skeleton className="h-3 w-64" />
							</div>
						</div>
					))}
				</div>
			) : !data?.rules.length ? (
				<div className="flex items-center gap-3 rounded-xl border border-dashed px-4 py-4">
					<span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
						<ListFilter className="size-4" />
					</span>
					<div className="flex flex-col gap-0.5">
						<p className="text-sm font-medium">No rules yet</p>
						<p className="text-sm text-muted-foreground">
							Add one to reuse this channel, like "every security alert" or
							"deploy failures for one project".
						</p>
					</div>
				</div>
			) : (
				<div className="flex flex-col gap-2">
					{data.rules.map((rule) => (
						<div
							key={rule.id}
							className="group flex items-center gap-3 rounded-xl border bg-card/50 px-3 py-2.5 transition-all duration-100 hover:-translate-y-px hover:shadow-sm"
						>
							<span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
								<ListFilter className="size-4" />
							</span>
							<div className="flex min-w-0 flex-1 flex-col">
								<span className="truncate text-sm font-medium">
									{rule.name}
								</span>
								<span className="truncate text-xs text-muted-foreground">
									{describeEvents(rule.events)} ·{" "}
									{projectNames(rule.projectIds)}
								</span>
							</div>
							<div className="flex items-center gap-1 opacity-70 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
								<Button
									type="button"
									variant="ghost"
									size="icon"
									aria-label={`Send a test for ${rule.name}`}
									title="Send test"
									disabled={test.isPending}
									onClick={() =>
										test.mutate({
											notificationId,
											ruleName: rule.name,
											events: rule.events,
										})
									}
								>
									<Send className="size-3.5" />
								</Button>
								<Button
									type="button"
									variant="ghost"
									size="icon"
									aria-label={`Edit ${rule.name}`}
									onClick={() => openEditor(rule)}
								>
									<Pencil className="size-3.5" />
								</Button>
								<Button
									type="button"
									variant="ghost"
									size="icon"
									aria-label={`Remove ${rule.name}`}
									className="hover:text-destructive"
									onClick={() => deleteRule(rule)}
								>
									<Trash2 className="size-3.5" />
								</Button>
							</div>
							<Switch
								aria-label={rule.enabled ? "Turn off" : "Turn on"}
								checked={rule.enabled}
								onCheckedChange={(enabled) =>
									update.mutate({ ruleId: rule.id, enabled })
								}
							/>
						</div>
					))}
				</div>
			)}
			<RuleEditor
				open={editorOpen}
				onOpenChange={setEditorOpen}
				notificationId={notificationId}
				rule={editing}
			/>
		</div>
	);
};
