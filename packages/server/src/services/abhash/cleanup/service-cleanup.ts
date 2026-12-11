import path from "node:path";
import { and, eq, isNotNull, ne } from "drizzle-orm";
import { paths } from "../../../constants";
import { db } from "../../../db";
import { server } from "../../../db/schema";
import { execAsync, execAsyncRemote } from "../../../utils/process/execAsync";
import { HOST_TARGET } from "../builds/placement";
import { quoteForShell } from "../ssh/elevate";

type BuiltApp = {
	appName: string;
	serverId: string | null;
	buildServerId: string | null;
	buildPlacement?: "host" | "auto" | null;
	organizationId: string;
};

const run = (target: string, command: string) =>
	target === HOST_TARGET
		? execAsync(command)
		: execAsyncRemote(target, command);

/** Every machine that may hold a build of this app: where it runs and builds. */
export const buildTargetsOf = async (app: BuiltApp): Promise<string[]> => {
	const targets = new Set<string>([app.serverId ?? HOST_TARGET]);
	if (app.buildServerId) targets.add(app.buildServerId);
	if (app.buildPlacement === "host" || app.buildPlacement === "auto")
		targets.add(HOST_TARGET);
	if (app.buildPlacement === "auto") {
		const builders = await db.query.server.findMany({
			where: and(
				eq(server.organizationId, app.organizationId),
				ne(server.serverType, "deploy"),
				isNotNull(server.sshKeyId),
			),
			columns: { serverId: true },
		});
		for (const b of builders) targets.add(b.serverId);
	}
	return [...targets];
};

/**
 * Images are named after the app, locally (`app:latest`) or under a registry
 * (`registry/ns/app:latest`), so this matches the last path segment exactly.
 */
export const removeAppImagesCommand = (appName: string) => {
	const pattern = `(^|/)${appName.replace(/[.[\]()*+?^$|\\]/g, "\\$&")}:`;
	return `docker image ls --format '{{.Repository}}:{{.Tag}}' 2>/dev/null | grep -E ${quoteForShell(pattern)} | xargs -r docker image rm >/dev/null 2>&1 || true`;
};

/** After a delete: the code checkout and the app's images, on every server it touched. */
export const cleanupDeletedApp = async (app: BuiltApp) => {
	const targets = await buildTargetsOf(app);
	await Promise.allSettled(
		targets.map((target) => {
			const { APPLICATIONS_PATH } = paths(target !== HOST_TARGET);
			const code = path.join(APPLICATIONS_PATH, app.appName);
			return run(
				target,
				`rm -rf ${quoteForShell(code)}; ${removeAppImagesCommand(app.appName)}`,
			);
		}),
	);
};

/** After a stop: the service's exited task containers, which only take space. */
export const cleanupStoppedService = (
	appName: string,
	serverId: string | null,
) =>
	run(
		serverId ?? HOST_TARGET,
		`docker container prune --force --filter ${quoteForShell(`label=com.docker.swarm.service.name=${appName}`)} >/dev/null 2>&1 || true`,
	).catch(() => undefined);

/** The image id an app's `latest` tag points at on a server, if any. */
export const currentImageId = async (
	target: string,
	imageRef: string,
): Promise<string | null> => {
	try {
		const { stdout } = await run(
			target,
			`docker image inspect --format '{{.Id}}' ${quoteForShell(imageRef)} 2>/dev/null || true`,
		);
		return stdout.trim() || null;
	} catch {
		return null;
	}
};

const SUPERSEDED_GRACE_MS = 3 * 60_000;

/**
 * After an update, the image the app ran before is no longer named and only
 * takes space. It is removed a few minutes later, once Swarm has replaced the
 * old task; `docker image rm` refuses an image a container still uses.
 */
export const removeSupersededImage = (
	targets: string[],
	previousId: string | null,
	currentId: string | null,
) => {
	if (!previousId || previousId === currentId) return;
	setTimeout(() => {
		for (const target of targets) {
			void run(
				target,
				`docker image rm ${quoteForShell(previousId)} >/dev/null 2>&1 || true`,
			).catch(() => undefined);
		}
	}, SUPERSEDED_GRACE_MS).unref?.();
};
