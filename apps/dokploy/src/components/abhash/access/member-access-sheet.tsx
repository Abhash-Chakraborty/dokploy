import type { ReactNode } from "react";
import { toast } from "sonner";
import { AlertBlock } from "~/components/shared/alert-block";
import { Badge } from "~/components/ui/badge";
import { Label } from "~/components/ui/label";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
	SheetTrigger,
} from "~/components/ui/sheet";
import { Switch } from "~/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { api } from "~/utils/api";
import { ExplainAccess } from "./explain-access";
import { GrantsEditor } from "./grants-editor";

type Props = {
	userId: string;
	memberId: string;
	apiKeysOff: boolean;
	name: string;
	email: string;
	role: string;
	teams: { id: string; name: string }[];
	canEdit: boolean;
	children: ReactNode;
};

export const MemberAccessSheet = ({
	userId,
	memberId,
	apiKeysOff,
	name,
	email,
	role,
	teams,
	canEdit,
	children,
}: Props) => {
	const { data: status } = api.access.status.useQuery();
	const privileged = role === "owner" || role === "admin";
	const utils = api.useUtils();
	const setApiKeys = api.access.members.setApiKeys.useMutation({
		onSuccess: () => utils.access.members.list.invalidate(),
		onError: (error) => toast.error(error.message),
	});

	return (
		<Sheet>
			<SheetTrigger asChild>{children}</SheetTrigger>
			<SheetContent className="w-full overflow-x-hidden overflow-y-auto sm:max-w-xl">
				<SheetHeader>
					<SheetTitle>{name || email}</SheetTitle>
					<SheetDescription>
						{email} · organization role <strong>{role}</strong>
					</SheetDescription>
				</SheetHeader>
				<div className="flex flex-col gap-4 px-4 pb-6">
					{privileged ? (
						<AlertBlock>
							Owners and admins can reach every project, so per-project grants
							do not apply to them. Change the organization role to limit
							access.
						</AlertBlock>
					) : !status?.rbacV2 ? (
						<AlertBlock type="warning">
							Grants take effect once the owner turns on per-project access
							(Organization → Members). Until then the legacy permission editor
							applies.
						</AlertBlock>
					) : null}

					{!privileged && status?.rbacV2 && (
						<div className="flex items-start justify-between gap-4 rounded-lg border p-3">
							<div className="flex flex-col gap-0.5">
								<Label htmlFor={`api-keys-${memberId}`}>
									Personal API keys
								</Label>
								<p className="text-xs text-muted-foreground">
									Lets them connect the CLI or a coding agent. Keys have the
									same access as this member. Turning this off stops their
									existing keys at once.
								</p>
							</div>
							<Switch
								id={`api-keys-${memberId}`}
								checked={!apiKeysOff}
								disabled={!canEdit || setApiKeys.isPending}
								onCheckedChange={(enabled) =>
									setApiKeys.mutate({ memberId, enabled })
								}
							/>
						</div>
					)}

					{!privileged && (
						<Tabs defaultValue="grants">
							<TabsList>
								<TabsTrigger value="grants">Access</TabsTrigger>
								<TabsTrigger value="effective">Effective access</TabsTrigger>
							</TabsList>
							<TabsContent value="grants" className="flex flex-col gap-4 pt-2">
								<GrantsEditor
									subjectType="user"
									subjectId={userId}
									canEdit={canEdit}
								/>
								{teams.length > 0 && (
									<div className="flex flex-col gap-2">
										<h4 className="text-sm font-medium">Through teams</h4>
										<div className="flex flex-wrap gap-1">
											{teams.map((t) => (
												<Badge key={t.id} variant="outline">
													{t.name}
												</Badge>
											))}
										</div>
										<p className="text-xs text-muted-foreground">
											Team access is managed on the Teams tab.
										</p>
									</div>
								)}
							</TabsContent>
							<TabsContent value="effective" className="pt-2">
								<ExplainAccess userId={userId} />
							</TabsContent>
						</Tabs>
					)}
				</div>
			</SheetContent>
		</Sheet>
	);
};
