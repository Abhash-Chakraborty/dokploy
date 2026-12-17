import {
	Boxes,
	ChevronRight,
	FolderKanban,
	GitBranch,
	Globe,
	Layers,
	Plus,
	Server,
	Trash2,
} from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { FormActions, SettingRow } from "~/components/shared/layout";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Label } from "~/components/ui/label";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectLabel,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import { api, type RouterOutputs } from "~/utils/api";

type Scopes = RouterOutputs["access"]["scopes"];
type ScopeType =
	| "organization"
	| "project"
	| "environment"
	| "service"
	| "server"
	| "gitProvider";

export const SCOPE_META: Record<
	ScopeType,
	{ label: string; icon: typeof Globe }
> = {
	organization: { label: "All projects", icon: Globe },
	project: { label: "Project", icon: FolderKanban },
	environment: { label: "Environment", icon: Layers },
	service: { label: "Service", icon: Boxes },
	server: { label: "Server", icon: Server },
	gitProvider: { label: "Git provider", icon: GitBranch },
};

/** Human-readable name for a scope, from the scope tree. */
export const useScopeNames = (scopes: Scopes | undefined) =>
	useMemo(() => {
		const names = new Map<string, string>();
		for (const p of scopes?.projects ?? []) {
			names.set(`project:${p.id}`, p.name);
			for (const e of p.environments) {
				names.set(`environment:${e.id}`, `${p.name} / ${e.name}`);
				for (const s of e.services) {
					names.set(`service:${s.id}`, `${p.name} / ${e.name} / ${s.name}`);
				}
			}
		}
		for (const s of scopes?.servers ?? []) {
			names.set(`server:${s.id}`, s.reserved ? `${s.name} (reserved)` : s.name);
		}
		for (const g of scopes?.gitProviders ?? []) {
			names.set(`gitProvider:${g.id}`, g.name);
		}
		return (type: ScopeType, id: string) =>
			type === "organization"
				? "Every project, now and future"
				: (names.get(`${type}:${id}`) ?? "Deleted resource");
	}, [scopes]);

const scopeOptions = (scopes: Scopes | undefined, type: ScopeType) => {
	if (!scopes) return [];
	switch (type) {
		case "project":
			return scopes.projects.map((p) => ({
				id: p.id,
				name: p.name,
				group: "",
			}));
		case "environment":
			return scopes.projects.flatMap((p) =>
				p.environments.map((e) => ({ id: e.id, name: e.name, group: p.name })),
			);
		case "service":
			return scopes.projects.flatMap((p) =>
				p.environments.flatMap((e) =>
					e.services.map((s) => ({
						id: s.id,
						name: `${s.name} (${s.type})`,
						group: `${p.name} / ${e.name}`,
					})),
				),
			);
		case "server":
			return scopes.servers.map((s) => ({
				id: s.id,
				name: s.reserved ? `${s.name} (reserved)` : s.name,
				group: "",
			}));
		case "gitProvider":
			return scopes.gitProviders.map((g) => ({
				id: g.id,
				name: `${g.name} (${g.type})`,
				group: "",
			}));
		default:
			return [];
	}
};

type Props = {
	subjectType: "user" | "team";
	subjectId: string;
	canEdit: boolean;
};

type Grant = RouterOutputs["access"]["bindings"]["list"][number];

// A server grant means "may use this server"; the role on it changes nothing,
// so one is stored only because every grant carries one.
const SERVER_GRANT_ROLE = "viewer";

// Dokploy adds these when a member creates a project, environment or service.
// Older ones carry their organization role ("@org") on that one item; newer
// ones make them admin of a project they created, or copy the role that let
// them create inside someone else's.
const isCreatorGrant = (g: Grant) =>
	g.subjectType === "user" && g.createdBy === g.subjectId;
const isOrgRoleCreatorGrant = (g: Grant) =>
	isCreatorGrant(g) && g.role === "@org";

/** The scopes that contain each environment and service. */
const useParents = (scopes: Scopes | undefined) =>
	useMemo(() => {
		const parents = new Map<string, string[]>();
		for (const p of scopes?.projects ?? []) {
			for (const e of p.environments) {
				parents.set(`environment:${e.id}`, [`project:${p.id}`]);
				for (const s of e.services) {
					parents.set(`service:${s.id}`, [
						`environment:${e.id}`,
						`project:${p.id}`,
					]);
				}
			}
		}
		return parents;
	}, [scopes]);

export const GrantsEditor = ({ subjectType, subjectId, canEdit }: Props) => {
	const utils = api.useUtils();
	const { data: grants, isLoading } = api.access.bindings.list.useQuery({
		subjectType,
		subjectId,
	});
	const { data: scopes } = api.access.scopes.useQuery(undefined, {
		enabled: canEdit,
	});
	const { data: roles } = api.access.roles.useQuery();
	const create = api.access.bindings.create.useMutation();
	const remove = api.access.bindings.remove.useMutation();
	const scopeName = useScopeNames(scopes);

	const [scopeType, setScopeType] = useState<ScopeType>("project");
	const [scopeId, setScopeId] = useState("");
	const [role, setRole] = useState("viewer");
	const [inherit, setInherit] = useState(true);

	const [showCovered, setShowCovered] = useState(false);
	const parents = useParents(scopes);

	const options = scopeOptions(scopes, scopeType);
	const groups = [...new Set(options.map((o) => o.group))];
	const needsId = scopeType !== "organization";
	const canInherit = scopeType === "project" || scopeType === "environment";
	const isServer = scopeType === "server";
	const roleLabel = (g: Grant) => {
		if (g.scopeType === "server") return "Can deploy to";
		if (isOrgRoleCreatorGrant(g)) return "Created by them";
		if (g.role === "@org") return "Organization role";
		return roles?.find((r) => r.role === g.role)?.label ?? g.role;
	};

	// A creator grant on an item already inside a project, environment or
	// all-projects grant of theirs adds nothing worth reading every time.
	const covered = useMemo(() => {
		const wide = new Set(
			(grants ?? [])
				.filter((g) => g.inherit)
				.map((g) => `${g.scopeType}:${g.scopeId}`),
		);
		return new Set(
			(grants ?? [])
				.filter(
					(g) =>
						isCreatorGrant(g) &&
						(wide.has("organization:") ||
							(parents.get(`${g.scopeType}:${g.scopeId}`) ?? []).some((key) =>
								wide.has(key),
							)),
				)
				.map((g) => g.id),
		);
	}, [grants, parents]);
	const visible = (grants ?? []).filter((g) => !covered.has(g.id));
	const hidden = (grants ?? []).filter((g) => covered.has(g.id));
	const hiddenNoun = hidden.every((g) => g.scopeType === "service")
		? hidden.length === 1
			? "service"
			: "services"
		: hidden.length === 1
			? "item"
			: "items";

	const add = async () => {
		await create
			.mutateAsync({
				subjectType,
				subjectId,
				role: isServer ? SERVER_GRANT_ROLE : role,
				scopeType,
				scopeId: needsId ? scopeId : "",
				inherit: scopeType === "organization" ? true : canInherit && inherit,
			})
			.then(async () => {
				await utils.access.bindings.invalidate();
				setScopeId("");
				toast.success("Access granted");
			})
			.catch((error: Error) => toast.error(error.message));
	};

	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-col gap-2">
				<h4 className="text-sm font-medium">
					{subjectType === "team" ? "Team access" : "Direct access"}
				</h4>
				{isLoading ? (
					<p className="text-sm text-muted-foreground">Loading…</p>
				) : !grants?.length ? (
					<p className="py-2 text-sm text-muted-foreground">
						No access granted yet.
					</p>
				) : (
					<ul className="divide-y divide-border/60 border-y border-border/60">
						{[...visible, ...(showCovered ? hidden : [])].map((g) => {
							const Icon = SCOPE_META[g.scopeType].icon;
							const creator = isCreatorGrant(g);
							return (
								<li
									key={g.id}
									className={
										covered.has(g.id)
											? "flex items-center gap-3 py-2 pl-4"
											: "flex items-center gap-3 py-2"
									}
								>
									<Icon className="size-4 shrink-0 text-muted-foreground" />
									<div className="min-w-0 flex-1">
										<p className="truncate text-sm">
											{scopeName(g.scopeType, g.scopeId)}
										</p>
										<p className="text-xs text-muted-foreground">
											{SCOPE_META[g.scopeType].label}
											{!g.inherit &&
											g.scopeType !== "service" &&
											g.scopeType !== "server"
												? " · this item only"
												: ""}
											{creator
												? isOrgRoleCreatorGrant(g)
													? " · their organization role, on this item only"
													: " · they created it"
												: g.source !== "manual"
													? ` · from ${g.source}`
													: ""}
										</p>
									</div>
									<Badge variant="secondary">{roleLabel(g)}</Badge>
									{canEdit &&
										(g.source === "manual" || g.source === "legacy") && (
											<Button
												variant="ghost"
												size="icon"
												aria-label="Remove access"
												onClick={async () => {
													await remove
														.mutateAsync({ bindingId: g.id })
														.then(() => utils.access.bindings.invalidate())
														.catch((error: Error) =>
															toast.error(error.message),
														);
												}}
											>
												<Trash2 className="size-4" />
											</Button>
										)}
								</li>
							);
						})}
						{hidden.length > 0 && (
							<li>
								<button
									type="button"
									onClick={() => setShowCovered((open) => !open)}
									aria-expanded={showCovered}
									className="flex w-full items-center gap-1.5 py-2 text-left text-xs text-muted-foreground transition-colors hover:text-foreground"
								>
									<ChevronRight
										className={
											showCovered
												? "size-3.5 rotate-90 transition-transform"
												: "size-3.5 transition-transform"
										}
									/>
									{hidden.length} created {hiddenNoun} covered by project access
								</button>
							</li>
						)}
					</ul>
				)}
			</div>

			{canEdit && (
				<div className="flex flex-col gap-3 rounded-lg bg-muted/40 p-3">
					<h4 className="text-sm font-medium">Grant access</h4>
					<div className="grid gap-3 sm:grid-cols-2">
						<div className="flex flex-col gap-1.5">
							<Label>Scope</Label>
							<Select
								value={scopeType}
								onValueChange={(v) => {
									setScopeType(v as ScopeType);
									setScopeId("");
								}}
							>
								<SelectTrigger>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{(Object.keys(SCOPE_META) as ScopeType[]).map((type) => (
										<SelectItem key={type} value={type}>
											{SCOPE_META[type].label}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>
						<div className="flex flex-col gap-1.5">
							<Label>Role</Label>
							{isServer ? (
								<p className="flex h-9 items-center text-sm text-muted-foreground">
									Can deploy to
								</p>
							) : (
								<Select value={role} onValueChange={setRole}>
									<SelectTrigger>
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										{roles?.map((r) => (
											<SelectItem key={r.role} value={r.role}>
												{r.label}
												{!r.builtin && " (custom)"}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							)}
						</div>
					</div>
					{needsId && (
						<div className="flex flex-col gap-1.5">
							<Label>{SCOPE_META[scopeType].label}</Label>
							<Select value={scopeId} onValueChange={setScopeId}>
								<SelectTrigger>
									<SelectValue
										placeholder={
											options.length
												? `Choose a ${SCOPE_META[scopeType].label.toLowerCase()}`
												: "Nothing to choose"
										}
									/>
								</SelectTrigger>
								<SelectContent>
									{groups.map((group) => (
										<SelectGroup key={group || "all"}>
											{group && <SelectLabel>{group}</SelectLabel>}
											{options
												.filter((o) => o.group === group)
												.map((o) => (
													<SelectItem key={o.id} value={o.id}>
														{o.name}
													</SelectItem>
												))}
										</SelectGroup>
									))}
								</SelectContent>
							</Select>
						</div>
					)}
					{canInherit && (
						<SettingRow
							htmlFor={`inherit-${subjectId}`}
							label="Include everything inside"
							description={`Also applies to its ${scopeType === "project" ? "environments and services" : "services"}, including ones created later.`}
							className="py-1"
							control={
								<Switch
									id={`inherit-${subjectId}`}
									checked={inherit}
									onCheckedChange={setInherit}
								/>
							}
						/>
					)}
					<FormActions className="pt-0">
						<Button
							onClick={add}
							isLoading={create.isPending}
							disabled={needsId && !scopeId}
						>
							<Plus className="size-4" />
							Grant
						</Button>
					</FormActions>
				</div>
			)}
		</div>
	);
};
