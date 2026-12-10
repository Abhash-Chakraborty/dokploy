import { File, Loader2 } from "lucide-react";
import { CodeEditor } from "~/components/shared/code-editor";
import { EmptyState } from "~/components/shared/layout";
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "~/components/ui/card";
import { api } from "~/utils/api";
import { UpdateTraefikConfig } from "./update-traefik-config";

interface Props {
	applicationId: string;
}

export const ShowTraefikConfig = ({ applicationId }: Props) => {
	const { data: permissions } = api.user.getPermissions.useQuery();
	const canRead = permissions?.traefikFiles.read ?? false;
	const { data, isPending } = api.application.readTraefikConfig.useQuery(
		{
			applicationId,
		},
		{ enabled: !!applicationId && canRead },
	);

	if (!canRead) return null;

	return (
		<Card>
			<CardHeader>
				<CardTitle>Traefik</CardTitle>
				<CardDescription>
					The Traefik config for this application. Edit it only when you need
					to: a broken config can take the application offline.
				</CardDescription>
				{!isPending && data && (
					<CardAction>
						<UpdateTraefikConfig applicationId={applicationId} />
					</CardAction>
				)}
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				{isPending ? (
					<span className="flex items-center gap-2 text-[13px] text-muted-foreground">
						<Loader2 className="size-4 animate-spin" />
						Loading...
					</span>
				) : !data ? (
					<EmptyState
						icon={File}
						title="No Traefik config found"
						description="It is created when the application is deployed."
					/>
				) : (
					<div className="flex max-h-140 min-h-40 flex-col overflow-y-auto">
						<CodeEditor
							lineWrapping
							value={data || "Empty"}
							disabled
							className="font-mono"
						/>
					</div>
				)}
			</CardContent>
		</Card>
	);
};
