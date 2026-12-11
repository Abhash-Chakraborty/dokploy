import type { TileSpan } from "~/components/shared/layout";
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
	span?: TileSpan;
}
export const ShowInternalLibsqlCredentials = ({ libsqlId, span }: Props) => {
	const { data } = api.libsql.one.useQuery({ libsqlId });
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
