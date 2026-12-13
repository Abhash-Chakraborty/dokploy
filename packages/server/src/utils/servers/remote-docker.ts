import { docker } from "@dokploy/server/constants";
import { pinnedSshTarget } from "@dokploy/server/services/abhash/ssh/pool";
import { findServerById } from "@dokploy/server/services/server";
import Dockerode from "dockerode";
import { sshKeepalive } from "../process/execAsync";

/**
 * The options for Docker over SSH. docker-modem hands sshOptions to ssh2's
 * Client#connect for every request, so `hostVerifier` there is checked on
 * each connection: against the key pinned for the server, like the pool,
 * and only the preferred path may pin one.
 */
export const remoteDockerOptions = async (server: {
	serverId: string;
	ipAddress: string;
	organizationId?: string | null;
	port: number;
	username: string;
	sshKey?: { privateKey: string } | null;
}): Promise<Dockerode.DockerOptions> => {
	const target = await pinnedSshTarget(server);
	return {
		host: target.host,
		port: server.port,
		username: server.username,
		protocol: "ssh",
		sshOptions: {
			privateKey: server.sshKey?.privateKey,
			...sshKeepalive,
			hostVerifier: target.hostVerifier,
		},
	};
};

export const getRemoteDocker = async (serverId?: string | null) => {
	if (!serverId) return docker;
	const server = await findServerById(serverId);
	if (!server.sshKeyId) {
		throw new Error("No SSH key available for this server");
	}
	return new Dockerode(await remoteDockerOptions(server));
};
