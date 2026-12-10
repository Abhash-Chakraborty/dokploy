import { KeyValue, KeyValueList } from "~/components/shared/layout";
import { CredentialValue } from "~/components/shared/toggle-visibility-input";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "~/components/ui/card";
import { api } from "~/utils/api";

interface Props {
	libsqlId: string;
}
export const ShowInternalLibsqlCredentials = ({ libsqlId }: Props) => {
	const { data } = api.libsql.one.useQuery({ libsqlId });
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
					<KeyValue label="sqld node">
						<span className="capitalize">{data?.sqldNode ?? "-"}</span>
					</KeyValue>
					<KeyValue label="Password">
						<CredentialValue secret value={data?.databasePassword} />
					</KeyValue>
					<KeyValue label="HTTP port (container)">
						<CredentialValue value="8080" />
					</KeyValue>
					<KeyValue label="gRPC port (container)">
						<CredentialValue value="5001" />
					</KeyValue>
					<KeyValue label="Admin port (container)">
						<CredentialValue value="5000" />
					</KeyValue>
					<KeyValue label="Host">
						<CredentialValue value={data?.appName} />
					</KeyValue>
					<KeyValue label="Namespaces">
						{data?.enableNamespaces ? "Enabled" : "Disabled"}
					</KeyValue>
					<KeyValue label="Connection URL">
						<CredentialValue
							secret
							value={`http://${data?.databaseUser}:${data?.databasePassword}@${data?.appName}:8080`}
						/>
					</KeyValue>
					<KeyValue label="Replication URL">
						<CredentialValue
							secret
							value={`http://${data?.databaseUser}:${data?.databasePassword}@${data?.appName}:5001`}
						/>
					</KeyValue>
				</KeyValueList>
			</CardContent>
		</Card>
	);
};
