import { cleanAppName } from "@dokploy/server/db/schema";
import { TRPCError } from "@trpc/server";

/**
 * A compose service's app name is its `docker compose -p` project name, so it names the containers,
 * networks and volumes on the server. Renaming it after a deploy would orphan all of those, which is
 * why updates normally ignore it. Before the first deploy nothing exists under the old name yet, so a
 * rename is safe: that is how a service takes over an existing stack (same project name, same volumes).
 *
 * Returns the cleaned name to store, or null when nothing changes.
 */
export const renameBeforeFirstDeploy = (
	current: {
		appName: string;
		composeStatus: string | null;
		deployments: number;
	},
	requested: string | null | undefined,
): string | null => {
	if (requested === undefined || requested === null) return null;
	const next = cleanAppName(requested);
	if (!next) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "The app name can't be empty",
		});
	}
	if (next === current.appName) return null;
	if (!/^[a-z0-9][a-z0-9_-]*$/.test(next)) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message:
				"Use lowercase letters, digits, hyphens and underscores, starting with a letter or digit",
		});
	}
	if (current.deployments > 0 || (current.composeStatus ?? "idle") !== "idle") {
		throw new TRPCError({
			code: "CONFLICT",
			message:
				"The app name can only change here before the first deploy. On a deployed stack use Rename app name, which moves its containers and volumes",
		});
	}
	return next;
};
