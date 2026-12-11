import { toast } from "sonner";
import type { TileSpan } from "~/components/shared/layout";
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
	mariadbId: string;
	span?: TileSpan;
}
export const ShowInternalMariadbCredentials = ({ mariadbId, span }: Props) => {
	const { data } = api.mariadb.one.useQuery({ mariadbId });
	const utils = api.useUtils();
	const { mutateAsync: changePassword } =
		api.mariadb.changePassword.useMutation();
	return (
		<Card span={span}>
			<CardHeader>
				<CardTitle>Internal credentials</CardTitle>
				<CardDescription>
					For services on the same Docker network.
				</CardDescription>
			</CardHeader>
			<CardContent className="@container">
				<KeyValueList className="@3xl:grid-cols-[minmax(0,10rem)_minmax(0,1fr)_minmax(0,10rem)_minmax(0,1fr)] @3xl:gap-x-8">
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
										mariadbId,
										password: newPassword,
										type: "user",
									});
									toast.success("Password updated successfully");
									utils.mariadb.one.invalidate({ mariadbId });
								}}
							/>
						</CredentialValue>
					</KeyValue>
					<KeyValue label="Root password">
						<CredentialValue secret value={data?.databaseRootPassword}>
							<UpdateDatabasePassword
								label="Root password"
								onUpdatePassword={async (newPassword) => {
									await changePassword({
										mariadbId,
										password: newPassword,
										type: "root",
									});
									toast.success("Root password updated successfully");
									utils.mariadb.one.invalidate({ mariadbId });
								}}
							/>
						</CredentialValue>
					</KeyValue>
					<KeyValue label="Port (container)">
						<CredentialValue value="3306" />
					</KeyValue>
					<KeyValue label="Host">
						<CredentialValue value={data?.appName} />
					</KeyValue>
					<KeyValue label="Connection URL">
						<CredentialValue
							secret
							value={`mariadb://${data?.databaseUser}:${data?.databasePassword}@${data?.appName}:3306/${data?.databaseName}`}
						/>
					</KeyValue>
				</KeyValueList>
			</CardContent>
		</Card>
	);
};
