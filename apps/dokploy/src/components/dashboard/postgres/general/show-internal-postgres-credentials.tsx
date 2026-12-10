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
	postgresId: string;
}
export const ShowInternalPostgresCredentials = ({ postgresId }: Props) => {
	const { data } = api.postgres.one.useQuery({ postgresId });
	const utils = api.useUtils();
	const { mutateAsync: changePassword } =
		api.postgres.changePassword.useMutation();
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
						<CredentialValue value={data?.databaseUser} />
					</KeyValue>
					<KeyValue label="Database name">
						<CredentialValue value={data?.databaseName} />
					</KeyValue>
					<KeyValue label="Password">
						<CredentialValue secret value={data?.databasePassword}>
							<UpdateDatabasePassword
								onUpdatePassword={async (newPassword) => {
									await changePassword({
										postgresId,
										password: newPassword,
									});
									toast.success("Password updated successfully");
									utils.postgres.one.invalidate({ postgresId });
								}}
							/>
						</CredentialValue>
					</KeyValue>
					<KeyValue label="Port (container)">
						<CredentialValue value="5432" />
					</KeyValue>
					<KeyValue label="Host">
						<CredentialValue value={data?.appName} />
					</KeyValue>
					<KeyValue label="Connection URL">
						<CredentialValue
							secret
							value={`postgresql://${data?.databaseUser}:${data?.databasePassword}@${data?.appName}:5432/${data?.databaseName}`}
						/>
					</KeyValue>
				</KeyValueList>
			</CardContent>
		</Card>
	);
};

// ReplyError: MISCONF Redis is configured to save RDB snapshots, but it's currently unable to persist to disk. Commands that may modify the data set are disabled, because this instance is configured to report errors during writes if RDB snapshotting fails (stop-w
