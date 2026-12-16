import { ManageCustomRoles } from "~/components/abhash/roles/manage-custom-roles";
import { Bento, Tile } from "~/components/shared/layout";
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
		name: "Deployer",
		summary:
			"Deploy, redeploy, start, stop and cancel, and read logs. Nothing that creates, deletes or reconfigures, and no environment variables.",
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
	footnote,
}: {
	title: string;
	description: string;
	roles: { name: string; summary: string }[];
	variant: "secondary" | "outline";
	footnote?: string;
}) => (
	<Tile span={6} title={title} description={description}>
		<ul className="divide-y divide-border/70">
			{roles.map((r) => (
				<li
					key={r.name}
					className="grid grid-cols-[7rem_minmax(0,1fr)] items-start gap-4 py-3 first:pt-0 last:pb-0"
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
		{footnote && (
			<p className="mt-3 text-xs leading-5 text-muted-foreground">{footnote}</p>
		)}
	</Tile>
);

export const RolesTab = ({ canEdit }: { canEdit: boolean }) => (
	<Bento>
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
			footnote="Their server and git provider read applies only when the role is granted on all projects, and then skips reserved servers. Registry, destination, certificate and notification read never come from a grant: those follow the organization role."
		/>
		{canEdit && <ManageCustomRoles />}
	</Bento>
);
