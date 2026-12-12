import type { ContainerInfo } from "./inspect";

export type ImageDefaults = {
	env: string[];
	cmd: string[] | null;
	entrypoint: string[] | null;
	/** False for an image built on the server that no registry has. */
	pullable: boolean;
};

export type ApplicationPlan = {
	name: string;
	dockerImage: string;
	env: string;
	envCount: number;
	ports: {
		publishedPort: number;
		targetPort: number;
		protocol: "tcp" | "udp";
		publishMode: "host";
	}[];
	mounts: (
		| { type: "volume"; volumeName: string; mountPath: string }
		| { type: "bind"; hostPath: string; mountPath: string }
	)[];
	restartPolicySwarm: {
		Condition: "none" | "on-failure" | "any";
		MaxAttempts?: number;
	} | null;
	command: string | null;
	args: string[] | null;
	notes: string[];
};

const sameList = (a: string[] | null, b: string[] | null) =>
	JSON.stringify(a ?? []) === JSON.stringify(b ?? []);

const isLoopbackOrSpecific = (hostIp: string) =>
	hostIp !== "" && hostIp !== "0.0.0.0" && hostIp !== "::";

export const restartPolicyFor = (
	policy: ContainerInfo["restartPolicy"],
): ApplicationPlan["restartPolicySwarm"] => {
	switch (policy.name) {
		case "always":
		case "unless-stopped":
			return { Condition: "any" };
		case "on-failure":
			return policy.maxRetries > 0
				? { Condition: "on-failure", MaxAttempts: policy.maxRetries }
				: { Condition: "on-failure" };
		case "no":
			return { Condition: "none" };
		default:
			return null;
	}
};

/**
 * What a Dokploy application needs to run the same thing as a container
 * someone started by hand. Only env the container added on top of its image
 * is carried over, and the command only when it was overridden.
 */
export const applicationFromContainer = (
	container: ContainerInfo,
	image: ImageDefaults | null,
): ApplicationPlan => {
	const notes: string[] = [];
	const imageEnv = new Set(image?.env ?? []);
	const env = container.env.filter((entry) => !imageEnv.has(entry));

	const ports: ApplicationPlan["ports"] = [];
	const published = new Set<string>();
	for (const port of container.ports) {
		// Dokploy ports listen on every interface; a port kept to one address
		// (often 127.0.0.1) would become public.
		if (isLoopbackOrSpecific(port.hostIp)) {
			notes.push(
				`Port ${port.hostIp}:${port.hostPort} is bound to one address, so it is not published. Add it yourself if it should be public.`,
			);
			continue;
		}
		const key = `${port.hostPort}/${port.protocol}`;
		if (published.has(key)) continue;
		published.add(key);
		ports.push({
			publishedPort: port.hostPort,
			targetPort: port.containerPort,
			protocol: port.protocol,
			publishMode: "host",
		});
	}

	const mounts: ApplicationPlan["mounts"] = [];
	for (const mount of container.mounts) {
		if (mount.type === "volume" && mount.name) {
			if (mount.anonymous) {
				notes.push(
					`${mount.destination} uses an unnamed volume. It is mounted by its id, so the data stays, but give it a name when you can.`,
				);
			}
			mounts.push({
				type: "volume",
				volumeName: mount.name,
				mountPath: mount.destination,
			});
		} else if (mount.type === "bind") {
			mounts.push({
				type: "bind",
				hostPath: mount.source,
				mountPath: mount.destination,
			});
		} else {
			continue;
		}
		if (mount.readOnly) {
			notes.push(
				`${mount.destination} was read-only; Dokploy mounts it read-write.`,
			);
		}
	}

	let command: string | null = null;
	let args: string[] | null = null;
	const entrypointChanged =
		image !== null && !sameList(container.entrypoint, image.entrypoint);
	const cmdChanged = image !== null && !sameList(container.cmd, image.cmd);
	if (entrypointChanged) {
		command = (container.entrypoint ?? []).join(" ") || null;
		args = container.cmd && container.cmd.length > 0 ? container.cmd : null;
	} else if (cmdChanged) {
		args = container.cmd && container.cmd.length > 0 ? container.cmd : null;
	}

	const extraNetworks = container.networks.filter(
		(network) => !["bridge", "host", "none"].includes(network),
	);
	if (extraNetworks.length > 0) {
		notes.push(
			`It was on ${extraNetworks.join(", ")}. Dokploy runs it on dokploy-network instead.`,
		);
	}
	if (image && !image.pullable) {
		notes.push(
			"The image was built on this server and is not in a registry. The deploy pulls images, so it may fail; the original starts again if it does.",
		);
	}

	return {
		name: container.name,
		dockerImage: container.image,
		env: env.join("\n"),
		envCount: env.length,
		ports,
		mounts,
		restartPolicySwarm: restartPolicyFor(container.restartPolicy),
		command,
		args,
		notes,
	};
};
