import { toast } from "sonner";
import { KeyValue, KeyValueList } from "~/components/shared/layout";
import { CredentialValue } from "~/components/shared/toggle-visibility-input";
import { UpdateDatabasePassword } from "~/components/shared/update-database-password";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "~/components/ui/card";
import { api } from "~/utils/api";

interface Props {
	redisId: string;
}
export const ShowInternalRedisCredentials = ({ redisId }: Props) => {
	const { data } = api.redis.one.useQuery({ redisId });
	const utils = api.useUtils();
	const { mutateAsync: changePassword } =
		api.redis.changePassword.useMutation();
	return (
		<Card>
			<CardHeader>
				<CardTitle>Internal credentials</CardTitle>
				<CardDescription>
					For services on the same Docker network.
				</CardDescription>
			</CardHeader>
			<CardContent>
				<KeyValueList>
					<KeyValue label="User">
						<CredentialValue value="default" />
					</KeyValue>
					<KeyValue label="Password">
						<CredentialValue secret value={data?.databasePassword}>
							<UpdateDatabasePassword
								onUpdatePassword={async (newPassword) => {
									await changePassword({
										redisId,
										password: newPassword,
									});
									toast.success("Password updated successfully");
									utils.redis.one.invalidate({ redisId });
								}}
							/>
						</CredentialValue>
					</KeyValue>
					<KeyValue label="Port (container)">
						<CredentialValue value="6379" />
					</KeyValue>
					<KeyValue label="Host">
						<CredentialValue value={data?.appName} />
					</KeyValue>
					<KeyValue label="Connection URL">
						<CredentialValue
							secret
							value={`redis://default:${data?.databasePassword}@${data?.appName}:6379`}
						/>
					</KeyValue>
				</KeyValueList>
			</CardContent>
		</Card>
	);
};
