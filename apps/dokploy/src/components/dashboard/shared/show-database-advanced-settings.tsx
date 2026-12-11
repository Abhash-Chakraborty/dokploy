import { ShowResources } from "~/components/dashboard/application/advanced/show-resources";
import { ShowVolumes } from "~/components/dashboard/application/advanced/volumes/show-volumes";
import { AssignNetworks } from "~/components/dashboard/networks/assign-networks";
import { ShowCustomCommand } from "~/components/dashboard/postgres/advanced/show-custom-command";
import { Bento } from "~/components/shared/layout";
import { ShowClusterSettings } from "../application/advanced/cluster/show-cluster-settings";
import { RebuildDatabase } from "./rebuild-database";

interface Props {
	id: string;
	type: "libsql" | "mariadb" | "mongo" | "mysql" | "postgres" | "redis";
}

export const ShowDatabaseAdvancedSettings = ({ id, type }: Props) => {
	const clustered = type !== "libsql";
	return (
		<Bento>
			<ShowCustomCommand id={id} type={type} />
			<ShowResources id={id} type={type} />
			{clustered ? (
				<ShowClusterSettings id={id} type={type} />
			) : (
				<RebuildDatabase id={id} type={type} />
			)}
			<ShowVolumes id={id} type={type} />
			<AssignNetworks id={id} type={type} />
			{clustered && <RebuildDatabase id={id} type={type} />}
		</Bento>
	);
};
