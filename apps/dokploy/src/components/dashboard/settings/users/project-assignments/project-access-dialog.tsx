import { Plus, Trash2, Users, UsersRound } from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { RoleBadge } from "~/components/shared/user-picker";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectLabel,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { matchesSearch, pluralize } from "~/lib/utils";
import { api } from "~/utils/api";

interface Props {
	projectId: string;
	projectName: string;
	/** Replaces the icon button, e.g. a labelled button on the project page. */
	trigger?: ReactNode;
}

const scopeLabel = (scopeType: string, scopeName: string) => {
	if (scopeType === "organization") return "Every project";
	if (scopeType === "project") return "Whole project";
	return scopeName;
};

/**
 * Who can reach a project and through which grant. With per-project access on,
 * admins grant or revoke roles here; otherwise it lists the legacy access.
 */
export const ProjectAccessDialog = ({
	projectId,
	projectName,
	trigger,
}: Props) => {
	const utils = api.useUtils();
	const [isOpen, setIsOpen] = useState(false);
	const [search, setSearch] = useState("");
	const [subject, setSubject] = useState("");
	const [role, setRole] = useState("deployer");
	const { data: me } = api.user.get.useQuery();
	const canEdit = me?.role === "owner" || me?.role === "admin";
	const { data, isPending } = api.access.projectAccess.useQuery(
		{ projectId },
		{ enabled: isOpen },
	);
	const engine = !!data?.engine;
	const { data: roles } = api.access.roles.useQuery(undefined, {
		enabled: isOpen && engine,
	});
	const { data: members } = api.access.members.list.useQuery(undefined, {
		enabled: isOpen && engine && canEdit,
	});
	const { data: teams } = api.access.teams.list.useQuery(undefined, {
		enabled: isOpen && engine && canEdit,
	});
	const create = api.access.bindings.create.useMutation();
	const remove = api.access.bindings.remove.useMutation();

	const roleLabel = (key: string) =>
		key === "@org"
			? "Organization role"
			: (roles?.find((r) => r.role === key)?.label ?? key);

	const refresh = () =>
		Promise.all([
			utils.access.projectAccess.invalidate({ projectId }),
			utils.access.bindings.invalidate(),
		]);

	const grant = async () => {
		const [subjectType, subjectId = ""] = subject.split(":") as [
			"user" | "team",
			string,
		];
		await create
			.mutateAsync({
				subjectType,
				subjectId,
				role,
				scopeType: "project",
				scopeId: projectId,
				inherit: true,
			})
			.then(async () => {
				await refresh();
				setSubject("");
				toast.success("Access granted");
			})
			.catch((error: Error) => toast.error(error.message));
	};

	const revoke = async (bindingId: string) => {
		await remove
			.mutateAsync({ bindingId })
			.then(async () => {
				await refresh();
				toast.success("Access removed");
			})
			.catch((error: Error) => toast.error(error.message));
	};

	const grants = (data?.grants ?? []).filter((g) =>
		matchesSearch(search, g.subjectName, g.subjectEmail ?? ""),
	);
	const legacy = (data?.legacy ?? []).filter((p) =>
		matchesSearch(search, p.name, p.email),
	);
	const total = (data?.grants.length ?? 0) + (data?.legacy.length ?? 0);
	const grantable = (members ?? []).filter(
		(m) => m.role !== "owner" && m.role !== "admin",
	);

	return (
		<Dialog
			open={isOpen}
			onOpenChange={(open) => {
				setIsOpen(open);
				if (!open) setSearch("");
			}}
		>
			<DialogTrigger asChild>
				{trigger ?? (
					<Button
						variant="ghost"
						size="icon"
						className="size-8 shrink-0"
						title="View access"
						aria-label="View access"
					>
						<Users className="size-4" />
					</Button>
				)}
			</DialogTrigger>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle className="truncate">
						Access to {projectName}
					</DialogTitle>
					<DialogDescription>
						{isPending || !data
							? "Loading..."
							: `${data.admins.length} owners and admins reach every project. ${pluralize(total, engine ? "grant" : "member")} here.`}
					</DialogDescription>
				</DialogHeader>
				{data && (
					<div className="flex min-w-0 flex-col gap-3">
						{total > 8 && (
							<Input
								value={search}
								onChange={(event) => setSearch(event.target.value)}
								placeholder="Search by name or email"
							/>
						)}
						<ul className="max-h-72 divide-y overflow-y-auto rounded-md border">
							{engine
								? grants.map((g) => (
										<li
											key={g.id}
											className="flex min-h-11 items-center gap-2 px-3 py-1.5 text-sm"
										>
											{g.subjectType === "team" ? (
												<UsersRound className="size-4 shrink-0 text-muted-foreground" />
											) : null}
											<div className="min-w-0 flex-1">
												<p className="truncate">
													{g.subjectName || g.subjectEmail}
													{g.teamSize !== null && (
														<span className="text-muted-foreground">
															{" "}
															· {pluralize(g.teamSize, "member")}
														</span>
													)}
												</p>
												<p className="truncate text-xs text-muted-foreground">
													{g.fixed === "owner"
														? "Every project, as the organization owner"
														: scopeLabel(g.scopeType, g.scopeName)}
													{g.fixed === "self" ? " · you" : ""}
													{g.source === "legacy" && g.fixed !== "owner"
														? " · carried over"
														: ""}
													{g.source === "sso" || g.source === "scim"
														? ` · from ${g.source.toUpperCase()}`
														: ""}
												</p>
											</div>
											{g.fixed === "owner" ? (
												<Badge
													className="shrink-0"
													title="The owner reaches every project. Their access can't be removed."
												>
													Owner
												</Badge>
											) : (
												<Badge variant="secondary" className="shrink-0">
													{roleLabel(g.role)}
												</Badge>
											)}
											{canEdit &&
												!g.fixed &&
												g.scopeType !== "organization" &&
												(g.source === "manual" || g.source === "legacy") && (
													<Button
														variant="ghost"
														size="icon"
														className="size-8 shrink-0"
														aria-label={`Remove access for ${g.subjectName || g.subjectEmail}`}
														disabled={remove.isPending}
														onClick={() => revoke(g.id)}
													>
														<Trash2 className="size-4" />
													</Button>
												)}
										</li>
									))
								: legacy.map((p) => (
										<li
											key={p.userId}
											className="flex h-9 items-center gap-2 px-3 text-sm"
										>
											<span className="truncate">{p.name || p.email}</span>
											{p.name && (
												<span className="truncate text-xs text-muted-foreground">
													{p.email}
												</span>
											)}
											<RoleBadge role={p.role} className="ml-auto" />
										</li>
									))}
							{(engine ? grants : legacy).length === 0 && (
								<li className="h-9 truncate px-3 text-sm leading-9 text-muted-foreground">
									{search.trim()
										? `Nothing matches "${search.trim()}"`
										: "Only owners and admins"}
								</li>
							)}
						</ul>

						{!engine && canEdit && (
							<p className="text-xs text-muted-foreground">
								Turn on per-project access under Members & access to grant roles
								from here.
							</p>
						)}

						{engine && canEdit && (
							<div className="flex flex-col gap-2 rounded-lg bg-muted/40 p-3">
								<p className="text-sm font-medium">Grant access</p>
								<div className="grid gap-2 sm:grid-cols-[1fr_9rem_auto]">
									<Select value={subject} onValueChange={setSubject}>
										<SelectTrigger aria-label="Who">
											<SelectValue placeholder="Member or team" />
										</SelectTrigger>
										<SelectContent>
											<SelectGroup>
												<SelectLabel>Members</SelectLabel>
												{grantable.map((m) => (
													<SelectItem key={m.userId} value={`user:${m.userId}`}>
														{m.user.name || m.user.email}
													</SelectItem>
												))}
											</SelectGroup>
											{!!teams?.length && (
												<SelectGroup>
													<SelectLabel>Teams</SelectLabel>
													{teams.map((t) => (
														<SelectItem key={t.id} value={`team:${t.id}`}>
															{t.name}
														</SelectItem>
													))}
												</SelectGroup>
											)}
										</SelectContent>
									</Select>
									<Select value={role} onValueChange={setRole}>
										<SelectTrigger aria-label="Role">
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											{roles?.map((r) => (
												<SelectItem key={r.role} value={r.role}>
													{r.label}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
									<Button
										onClick={grant}
										isLoading={create.isPending}
										disabled={!subject}
									>
										<Plus className="size-4" />
										Grant
									</Button>
								</div>
								<p className="text-xs text-muted-foreground">
									Covers every environment and service in this project.
								</p>
							</div>
						)}
					</div>
				)}
			</DialogContent>
		</Dialog>
	);
};
