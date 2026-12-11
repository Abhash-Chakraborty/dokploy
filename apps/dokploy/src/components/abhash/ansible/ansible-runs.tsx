import { Play, Plus, ScrollText, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import {
	Bento,
	EmptyState,
	SettingRow,
	Tile,
} from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { ListSkeleton } from "~/components/shared/skeletons";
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
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";
import { api, type RouterOutputs } from "~/utils/api";

type Template = RouterOutputs["ansible"]["templates"][number];
type Project = RouterOutputs["ansible"]["projects"][number];

const fail = (error: Error) => toast.error(error.message);

const EditProject = ({ project }: { project: Project }) => {
	const utils = api.useUtils();
	const [open, setOpen] = useState(false);
	const [file, setFile] = useState(Object.keys(project.files)[0] ?? "");
	const [files, setFiles] = useState(project.files);
	const [newFile, setNewFile] = useState("");
	const save = api.ansible.saveProject.useMutation();
	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger asChild>
				<Button variant="outline" size="sm">
					Edit files
				</Button>
			</DialogTrigger>
			<DialogContent className="sm:max-w-3xl">
				<DialogHeader>
					<DialogTitle>{project.name}</DialogTitle>
					<DialogDescription>
						Playbooks and the files they use.
					</DialogDescription>
				</DialogHeader>
				<div className="flex gap-2">
					<Select value={file} onValueChange={setFile}>
						<SelectTrigger className="w-64">
							<SelectValue placeholder="Pick a file" />
						</SelectTrigger>
						<SelectContent>
							{Object.keys(files).map((name) => (
								<SelectItem key={name} value={name}>
									{name}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<Input
						value={newFile}
						placeholder="new-playbook.yml"
						onChange={(event) => setNewFile(event.target.value)}
					/>
					<Button
						variant="outline"
						size="icon"
						aria-label="Add file"
						onClick={() => {
							if (!newFile) return;
							setFiles({
								...files,
								[newFile]: "- hosts: dokploy\n  tasks: []\n",
							});
							setFile(newFile);
							setNewFile("");
						}}
					>
						<Plus className="size-4" />
					</Button>
				</div>
				<Textarea
					rows={18}
					spellCheck={false}
					className="font-mono text-xs"
					value={files[file] ?? ""}
					onChange={(event) =>
						setFiles({ ...files, [file]: event.target.value })
					}
				/>
				<DialogFooter>
					<Button
						isLoading={save.isPending}
						onClick={async () => {
							await save
								.mutateAsync({
									id: project.id,
									name: project.name,
									description: project.description,
									files,
								})
								.then(async () => {
									toast.success("Saved");
									await utils.ansible.invalidate();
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

const EditTemplate = ({
	projects,
	template,
}: {
	projects: Project[];
	template?: Template;
}) => {
	const utils = api.useUtils();
	const [open, setOpen] = useState(false);
	const [name, setName] = useState(template?.name ?? "");
	const [projectId, setProjectId] = useState(
		template?.projectId ?? projects[0]?.id ?? "",
	);
	const [playbook, setPlaybook] = useState(template?.playbook ?? "ping.yml");
	const [all, setAll] = useState(template?.targets.all ?? true);
	const [become, setBecome] = useState(template?.become ?? true);
	const [cron, setCron] = useState(template?.cronExpression ?? "");
	const { data: servers } = api.server.all.useQuery();
	const [serverIds, setServerIds] = useState<string[]>(
		template?.targets.serverIds ?? [],
	);
	const save = api.ansible.saveTemplate.useMutation();
	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger asChild>
				{template ? (
					<Button variant="ghost" size="sm">
						Edit
					</Button>
				) : (
					<Button>
						<Plus className="size-4" />
						New run
					</Button>
				)}
			</DialogTrigger>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{template ? "Edit run" : "New run"}</DialogTitle>
					<DialogDescription>
						Check mode reports what would change, without changing it.
					</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-3">
					<div className="grid gap-3 sm:grid-cols-2">
						<div className="flex flex-col gap-1.5">
							<Label>Name</Label>
							<Input
								value={name}
								onChange={(event) => setName(event.target.value)}
							/>
						</div>
						<div className="flex flex-col gap-1.5">
							<Label>Playbook file</Label>
							<Input
								value={playbook}
								onChange={(event) => setPlaybook(event.target.value)}
							/>
						</div>
					</div>
					<div className="flex flex-col gap-1.5">
						<Label>Project</Label>
						<Select value={projectId} onValueChange={setProjectId}>
							<SelectTrigger>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{projects.map((project) => (
									<SelectItem key={project.id} value={project.id}>
										{project.name}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
					<SettingRow
						htmlFor="ansible-all-servers"
						label="Every server"
						description="Otherwise pick them below."
						className="py-1"
						control={
							<Switch
								id="ansible-all-servers"
								checked={all}
								onCheckedChange={setAll}
							/>
						}
					/>
					{!all && (
						<div className="flex max-h-40 flex-col gap-1 overflow-auto rounded-md p-2 bg-muted/40">
							{servers?.map((server) => (
								<label
									key={server.serverId}
									className="flex items-center gap-2 text-sm"
								>
									<input
										type="checkbox"
										checked={serverIds.includes(server.serverId)}
										onChange={(event) =>
											setServerIds(
												event.target.checked
													? [...serverIds, server.serverId]
													: serverIds.filter((id) => id !== server.serverId),
											)
										}
									/>
									{server.name}
								</label>
							))}
						</div>
					)}
					<SettingRow
						htmlFor="ansible-become"
						label="Run with sudo (become)"
						className="py-1"
						control={
							<Switch
								id="ansible-become"
								checked={become}
								onCheckedChange={setBecome}
							/>
						}
					/>
					<div className="flex flex-col gap-1.5">
						<Label>Schedule (cron, optional)</Label>
						<Input
							value={cron}
							placeholder="0 4 * * *"
							onChange={(event) => setCron(event.target.value)}
						/>
					</div>
				</div>
				<DialogFooter>
					<Button
						isLoading={save.isPending}
						onClick={async () => {
							await save
								.mutateAsync({
									id: template?.id,
									name,
									projectId,
									playbook,
									targets: { all, serverIds },
									extraVars: template?.extraVars ?? {},
									checkMode: template?.checkMode ?? true,
									become,
									forks: template?.forks ?? 5,
									limitPattern: null,
									tags: [],
									cronExpression: cron || null,
									timezone: template?.timezone ?? "UTC",
									enabled: true,
								})
								.then(async () => {
									toast.success("Saved");
									await utils.ansible.invalidate();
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

export const AnsibleRuns = () => {
	const utils = api.useUtils();
	const { data: projects } = api.ansible.projects.useQuery();
	const { data: templates } = api.ansible.templates.useQuery();
	const run = api.ansible.run.useMutation();
	const remove = api.ansible.removeTemplate.useMutation();

	const start = async (id: string, checkMode: boolean) => {
		await run
			.mutateAsync({ id, checkMode, limit: null })
			.then((result) =>
				toast.success(
					result.approvalId
						? "Waiting for approval"
						: "Started — follow it in Activity",
				),
			)
			.catch(fail);
	};

	return (
		<PageContainer>
			<PageHeader
				title="Ansible"
				description="Playbooks run in a throwaway container, with host keys pinned."
				actions={
					projects && projects.length > 0 ? (
						<EditTemplate projects={projects} />
					) : undefined
				}
			/>

			<Bento>
				<Tile
					span={projects && projects.length > 0 ? 8 : 12}
					title="Runs"
					description="Check reports what a run would change; apply makes the change."
				>
					{!templates ? (
						<ListSkeleton rowHeight={56} columns={2} />
					) : templates.length === 0 ? (
						<EmptyState
							icon={Play}
							title="No runs yet"
							description="A run pairs a playbook with the servers it targets, optionally on a schedule."
							className="border-0 px-0 py-1"
						/>
					) : (
						<ul className="divide-y divide-border/70">
							{templates.map((template) => (
								<li
									key={template.id}
									className="grid min-h-14 grid-cols-1 items-center gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0 @2xl/bento:grid-cols-[minmax(0,1fr)_auto]"
								>
									<div className="min-w-0">
										<div className="flex items-center gap-2">
											<span className="truncate font-medium">
												{template.name}
											</span>
											<code className="truncate font-mono text-xs text-muted-foreground">
												{template.playbook}
											</code>
											{template.cronExpression && (
												<Badge variant="outline" className="font-mono">
													{template.cronExpression}
												</Badge>
											)}
										</div>
										<p className="text-[13px] text-muted-foreground">
											{template.targets.all
												? "Every server"
												: `${template.targets.serverIds.length} server(s)`}
											{template.become ? " · sudo" : ""}
										</p>
									</div>
									<div className="flex flex-wrap items-center gap-2 @2xl/bento:justify-end">
										<Button
											variant="outline"
											size="sm"
											onClick={() => start(template.id, true)}
										>
											Check
										</Button>
										<Button size="sm" onClick={() => start(template.id, false)}>
											<Play className="size-4" />
											Apply
										</Button>
										{projects && (
											<EditTemplate projects={projects} template={template} />
										)}
										<DialogAction
											title={`Delete ${template.name}?`}
											description="The playbook itself stays in its project."
											type="destructive"
											onClick={async () => {
												await remove
													.mutateAsync({ id: template.id })
													.then(async () => {
														toast.success("Deleted");
														await utils.ansible.invalidate();
													})
													.catch(fail);
											}}
										>
											<Button
												variant="danger"
												size="icon-sm"
												aria-label={`Delete ${template.name}`}
											>
												<Trash2 className="size-4" />
											</Button>
										</DialogAction>
									</div>
								</li>
							))}
						</ul>
					)}
				</Tile>

				{projects && projects.length > 0 && (
					<Tile
						span={4}
						title="Projects"
						description="Playbooks and the files they use."
					>
						<ul className="divide-y divide-border/70">
							{projects.map((project) => (
								<li
									key={project.id}
									className="flex min-h-12 items-center gap-3 py-2.5 first:pt-0 last:pb-0"
								>
									<ScrollText
										className="size-4 shrink-0 text-muted-foreground"
										aria-hidden
									/>
									<div className="min-w-0 flex-1">
										<p className="truncate font-medium">{project.name}</p>
										<p className="truncate text-[13px] text-muted-foreground">
											{project.description ||
												`${Object.keys(project.files).length} files`}
										</p>
									</div>
									<EditProject project={project} />
								</li>
							))}
						</ul>
					</Tile>
				)}
			</Bento>
		</PageContainer>
	);
};
