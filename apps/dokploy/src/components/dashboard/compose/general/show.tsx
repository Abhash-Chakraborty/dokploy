import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "~/components/ui/card";
import { usePermissions } from "~/hooks/use-permissions";
import { api } from "~/utils/api";
import { ComposeActions } from "./actions";
import { ShowProviderFormCompose } from "./generic/show";

interface Props {
	composeId: string;
}

export const ShowGeneralCompose = ({ composeId }: Props) => {
	const { data: permissions } = usePermissions();
	const { data } = api.compose.one.useQuery(
		{ composeId },
		{
			enabled: !!composeId,
		},
	);

	return (
		<>
			{/* The preview beside it is only shown to people who can read deployments. */}
			<Card span={permissions?.deployment.read ? 4 : 12}>
				<CardHeader>
					<CardTitle>Deploy</CardTitle>
					<CardDescription>
						{data?.composeType === "stack"
							? "Deployed as a Docker Swarm stack."
							: "Deployed with Docker Compose."}
					</CardDescription>
				</CardHeader>
				<CardContent>
					<ComposeActions composeId={composeId} />
				</CardContent>
			</Card>
			<ShowProviderFormCompose composeId={composeId} />
		</>
	);
};
