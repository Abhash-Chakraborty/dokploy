import { ManageCustomRoles } from "~/components/abhash/roles/manage-custom-roles";
import { SectionHeader } from "~/components/shared/layout";
import { Badge } from "~/components/ui/badge";

const ORG_ROLES = [
	{
		name: "Owner",
		summary:
			"Everything, including deleting the organization. One per organization.",
	},
	{
		name: "Admin",
		summary:
			"Everything except deleting the organization. Reaches every project.",
	},
	{
		name: "Member",
		summary:
			"Reaches only what it is granted, per project, environment or service.",
	},
];

const SCOPE_ROLES = [
	{
		name: "Viewer",
		summary:
			"Read services, deployments, logs, domains and backups. No environment variables, no changes.",
	},
	{
		name: "Developer",
		summary:
			"Deploy, edit environment variables, domains, volumes, backups and schedules; create environments and services. Cannot delete the project or open host terminals.",
	},
	{
		name: "Project admin",
		summary: "Full control of what is in scope, including deleting it.",
	},
];

const RoleList = ({
	title,
	description,
	roles,
	variant,
}: {
	title: string;
	description: string;
	roles: { name: string; summary: string }[];
	variant: "secondary" | "outline";
}) => (
	<div className="flex min-w-0 flex-col gap-3">
		<SectionHeader title={title} description={description} />
		<ul className="divide-y divide-border/70 border-y border-border/70">
			{roles.map((r) => (
				<li
					key={r.name}
					className="grid grid-cols-[7rem_minmax(0,1fr)] items-start gap-4 py-3"
				>
					<Badge variant={variant} className="mt-0.5 w-fit">
						{r.name}
					</Badge>
					<p className="text-[13px] leading-5 text-muted-foreground">
						{r.summary}
					</p>
				</li>
			))}
		</ul>
	</div>
);

export const RolesTab = ({ canEdit }: { canEdit: boolean }) => (
	<div className="flex flex-col gap-8">
		<div className="grid gap-8 lg:grid-cols-2">
			<RoleList
				title="Organization roles"
				description="One per member. Decides organization-wide powers: servers, registries, members, settings."
				roles={ORG_ROLES}
				variant="secondary"
			/>
			<RoleList
				title="Project roles"
				description="Granted to a member or team on all projects, a project, an environment or a service."
				roles={SCOPE_ROLES}
				variant="outline"
			/>
		</div>
		{canEdit && <ManageCustomRoles />}
	</div>
);
