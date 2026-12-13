import {
	ArrowRight,
	FileCode2,
	Pencil,
	Plus,
	ShieldCheck,
	Trash2,
	Users,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import { EmptyState, Tile } from "~/components/shared/layout";
import { ScrollList } from "~/components/shared/scroll-list";
import { ListSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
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
import { Switch } from "~/components/ui/switch";
import { cn } from "~/lib/utils";
import { api, type RouterOutputs } from "~/utils/api";
import {
	Chip,
	fail,
	NotOffered,
	type Overview,
	useNetworkScope,
	useScopedMutation,
} from "./network-shared";

type Group = RouterOutputs["secureNetwork"]["groups"]["items"][number];

export const RulesTile = ({
	overview,
	onOpenLines,
}: {
	overview: Overview;
	onOpenLines: (lines: { from: number; to: number }) => void;
}) => {
	const utils = api.useUtils();
	const { data, isPending, error } = api.secureNetwork.rules.useQuery(
		useNetworkScope(),
	);
	const toggle = useScopedMutation(
		api.secureNetwork.setRuleEnabled.useMutation({
			onSuccess: async (_, input) => {
				toast.success(input.enabled ? "Rule on" : "Rule off");
				await utils.secureNetwork.rules.invalidate();
			},
			onError: fail,
		}),
	);
	const canToggle = overview.capabilities.toggleRules;
	const isNetbird = overview.provider.kind === "netbird";

	return (
		<Tile
			span={7}
			title="Access rules"
			description={
				isNetbird
					? "Every NetBird policy, read as who can reach what. Dokploy's own policies are marked and stay as they are."
					: "Every grant and ACL in the policy file. Edit them in the Policy file tab; each row links to its lines."
			}
		>
			{error && <p className="text-sm text-destructive">{error.message}</p>}
			{isPending ? (
				<ListSkeleton columns={3} />
			) : !data?.offered ? (
				<NotOffered what="access rules" kind={overview.provider.kind} />
			) : data.items.length === 0 ? (
				<EmptyState
					icon={ShieldCheck}
					title="No access rules"
					description="Without rules no device can reach another. Add one in the Policy file tab."
				/>
			) : (
				<ScrollList maxHeight="32rem" label="Access rules">
					<ul className="flex flex-col">
						{data.items.map((rule, index) => (
							<li
								key={`${rule.id}-${index}`}
								className="t-route flex flex-wrap items-center gap-3 border-b border-border/50 py-2.5 last:border-b-0"
							>
								{canToggle ? (
									<Switch
										checked={rule.enabled}
										disabled={rule.managed || toggle.isPending}
										aria-label={`${rule.enabled ? "Turn off" : "Turn on"} ${rule.name}`}
										onCheckedChange={(enabled) =>
											toggle.mutate({ id: rule.id, name: rule.name, enabled })
										}
									/>
								) : (
									<span
										className={cn(
											"size-2 shrink-0 rounded-full",
											rule.action === "accept"
												? "bg-status-running"
												: "bg-status-failed",
										)}
										aria-hidden
									/>
								)}
								<div className="flex min-w-0 flex-1 flex-col gap-1">
									<span className="flex items-center gap-2 text-sm font-medium">
										<span className="truncate">{rule.name}</span>
										{rule.managed && <Badge variant="blue">Dokploy</Badge>}
										{rule.action === "drop" && (
											<Badge variant="red">drop</Badge>
										)}
										{!rule.enabled && <Badge variant="outline">off</Badge>}
									</span>
									<span className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
										{rule.sources.map((entry) => (
											<Chip key={`s-${entry}`}>{entry}</Chip>
										))}
										<ArrowRight className="size-3.5 shrink-0" aria-hidden />
										{rule.destinations.map((entry) => (
											<Chip key={`d-${entry}`}>{entry}</Chip>
										))}
									</span>
								</div>
								<span className="flex max-w-[40%] flex-wrap justify-end gap-1">
									{rule.ports.map((port) => (
										<Chip key={port} tone="muted">
											{port}
										</Chip>
									))}
								</span>
								{rule.lines && (
									<Button
										variant="ghost"
										size="sm"
										onClick={() =>
											onOpenLines(rule.lines as { from: number; to: number })
										}
									>
										<FileCode2 className="size-4" />
										Lines {rule.lines.from}–{rule.lines.to}
									</Button>
								)}
							</li>
						))}
					</ul>
				</ScrollList>
			)}
		</Tile>
	);
};

const GroupDialog = ({
	group,
	creating,
	onClose,
}: {
	group: Group | null;
	creating: boolean;
	onClose: () => void;
}) => {
	const utils = api.useUtils();
	const devices = api.secureNetwork.devices.useQuery(useNetworkScope(), {
		enabled: !creating,
	});
	const [name, setName] = useState(group?.name ?? "");
	const [members, setMembers] = useState<string[]>(
		group?.members.map((member) => member.id) ?? [],
	);
	const done = async (message: string) => {
		toast.success(message);
		await utils.secureNetwork.groups.invalidate();
		await utils.secureNetwork.devices.invalidate();
		onClose();
	};
	const create = useScopedMutation(
		api.secureNetwork.createGroup.useMutation({
			onSuccess: () => done("Group created"),
			onError: fail,
		}),
	);
	const rename = useScopedMutation(
		api.secureNetwork.renameGroup.useMutation({ onError: fail }),
	);
	const setMembers_ = useScopedMutation(
		api.secureNetwork.setGroupMembers.useMutation({
			onError: fail,
		}),
	);
	const save = async () => {
		if (creating) {
			create.mutate({ name: name.trim() });
			return;
		}
		if (!group) return;
		if (name.trim() !== group.name) {
			await rename.mutateAsync({
				id: group.id,
				from: group.name,
				name: name.trim(),
			});
		}
		await setMembers_.mutateAsync({
			id: group.id,
			name: name.trim(),
			peerIds: members,
		});
		await done("Group saved");
	};
	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent
				onKeyDown={(event) => {
					if (event.key === "Enter" && (event.ctrlKey || event.metaKey))
						void save();
				}}
			>
				<DialogHeader>
					<DialogTitle>
						{creating ? "New group" : `Edit ${group?.name}`}
					</DialogTitle>
					<DialogDescription>
						Groups are what access rules point at. A device can be in several.
					</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-2">
					<Label htmlFor="group-name">Name</Label>
					<Input
						id="group-name"
						value={name}
						autoFocus
						placeholder="ops-laptops"
						onChange={(event) => setName(event.target.value)}
					/>
				</div>
				{!creating && (
					<div className="flex flex-col gap-2">
						<Label>Devices</Label>
						<ul className="flex max-h-64 flex-col gap-1 overflow-auto rounded-lg border border-border/70 p-1">
							{devices.isPending && <ListSkeleton rowHeight={34} columns={1} />}
							{devices.data?.items.map((device) => (
								<li key={device.id}>
									<Label className="font-normal flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm hover:bg-muted/50">
										<Checkbox
											checked={members.includes(device.id)}
											onCheckedChange={(checked) =>
												setMembers((list) =>
													checked
														? [...list, device.id]
														: list.filter((id) => id !== device.id),
												)
											}
										/>
										<span className="min-w-0 flex-1 truncate">
											{device.name}
										</span>
										<span className="font-mono text-xs text-muted-foreground">
											{device.ip}
										</span>
									</Label>
								</li>
							))}
						</ul>
					</div>
				)}
				<DialogFooter>
					<Button variant="ghost" onClick={onClose}>
						Cancel
					</Button>
					<Button
						disabled={!name.trim()}
						isLoading={
							create.isPending || rename.isPending || setMembers_.isPending
						}
						onClick={() => void save()}
					>
						{creating ? "Create" : "Save"}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};

export const GroupsTile = ({ overview }: { overview: Overview }) => {
	const utils = api.useUtils();
	const { data, isPending, error } = api.secureNetwork.groups.useQuery(
		useNetworkScope(),
	);
	const [editing, setEditing] = useState<Group | "new" | null>(null);
	const remove = useScopedMutation(
		api.secureNetwork.deleteGroup.useMutation({
			onSuccess: async () => {
				toast.success("Group deleted");
				await utils.secureNetwork.groups.invalidate();
			},
			onError: fail,
		}),
	);
	const canEdit = overview.capabilities.editGroups;
	const isNetbird = overview.provider.kind === "netbird";
	const owned = (name: string) =>
		name.startsWith(`${overview.provider.prefix}-`) ||
		name.startsWith(`tag:${overview.provider.prefix}-`);

	return (
		<Tile
			span={5}
			title={isNetbird ? "Groups" : "Tags"}
			description={
				isNetbird
					? "Who is in which group. Groups from your identity provider are read-only."
					: "Tags from the policy file and the devices that carry them."
			}
			actions={
				canEdit ? (
					<Button size="sm" variant="outline" onClick={() => setEditing("new")}>
						<Plus className="size-4" />
						New group
					</Button>
				) : undefined
			}
		>
			{editing && (
				<GroupDialog
					group={editing === "new" ? null : editing}
					creating={editing === "new"}
					onClose={() => setEditing(null)}
				/>
			)}
			{error && <p className="text-sm text-destructive">{error.message}</p>}
			{isPending ? (
				<ListSkeleton rowHeight={48} columns={1} />
			) : !data?.offered ? (
				<NotOffered what="groups" kind={overview.provider.kind} />
			) : data.items.length === 0 ? (
				<EmptyState
					icon={Users}
					title={isNetbird ? "No groups yet" : "No tags yet"}
					description={
						isNetbird
							? "Create one, put devices in it, then point a rule at it."
							: "Add tags and their owners under tagOwners in the policy file."
					}
				/>
			) : (
				<ScrollList maxHeight="32rem" label="Groups">
					<ul className="flex flex-col">
						{data.items.map((group) => (
							<li
								key={group.id}
								className="t-route group flex items-center gap-3 border-b border-border/50 py-2 last:border-b-0"
							>
								<span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
									<Users className="size-4" aria-hidden />
								</span>
								<div className="flex min-w-0 flex-1 flex-col">
									<span className="flex items-center gap-2 truncate text-sm font-medium">
										{group.name}
										{owned(group.name) && <Badge variant="blue">Dokploy</Badge>}
										{group.readOnly && isNetbird && (
											<Badge variant="outline">synced</Badge>
										)}
									</span>
									<span className="truncate text-xs text-muted-foreground">
										{group.members.length === 0
											? "No devices"
											: group.members.map((member) => member.name).join(", ")}
									</span>
								</div>
								{canEdit && !group.readOnly && !owned(group.name) && (
									<div className="flex items-center gap-1 opacity-0 transition-opacity duration-100 group-focus-within:opacity-100 group-hover:opacity-100">
										<Button
											variant="ghost"
											size="icon-sm"
											aria-label={`Edit ${group.name}`}
											onClick={() => setEditing(group)}
										>
											<Pencil className="size-4" />
										</Button>
										<DialogAction
											title={`Delete group ${group.name}?`}
											description="Devices stay in the network; they only leave this group. Dokploy refuses if a rule still uses it."
											onClick={() =>
												remove.mutate({ id: group.id, name: group.name })
											}
										>
											<Button
												variant="danger"
												size="icon-sm"
												aria-label={`Delete ${group.name}`}
											>
												<Trash2 className="size-4" />
											</Button>
										</DialogAction>
									</div>
								)}
							</li>
						))}
					</ul>
				</ScrollList>
			)}
		</Tile>
	);
};
