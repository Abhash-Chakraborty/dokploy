import { eq } from "drizzle-orm";
import { db } from "../../../db";
import { registry } from "../../../db/schema";
import type { ApplicationNested } from "../../../utils/builders";
import { getPlatformDefaults } from "../platform-defaults";

export type RegistryChoice = {
	sourceType: string;
	serverId: string | null;
	buildServerId: string | null;
	buildPlacement?: "host" | "auto" | null;
	registryId: string | null;
	buildRegistryId: string | null;
	rollbackRegistryId: string | null;
	rollbackActive: boolean | null;
};

/**
 * Whether an application's image may be built on another server than the
 * one it runs on. Decided from settings alone, so a reload without a queue
 * placement names the same image the last deploy pushed.
 */
export const mayBuildElsewhere = (app: RegistryChoice) => {
	if (app.sourceType === "docker" || app.sourceType === "drop") return false;
	if (app.buildPlacement === "auto") return true;
	if (app.buildPlacement === "host") return app.serverId !== null;
	return !!app.buildServerId && app.buildServerId !== app.serverId;
};

/** The registries a deploy uses; the app's own choice always wins. */
export const registryFallback = (
	app: RegistryChoice,
	defaultRegistryId: string | null | undefined,
) => ({
	buildRegistryId:
		app.buildRegistryId ??
		(defaultRegistryId && !app.registryId && mayBuildElsewhere(app)
			? defaultRegistryId
			: null),
	rollbackRegistryId:
		app.rollbackRegistryId ??
		(defaultRegistryId && app.rollbackActive ? defaultRegistryId : null),
});

/** The default registry when it belongs to this organization. */
export const defaultRegistryFor = async (
	organizationId: string,
): Promise<string | null> => {
	const { defaultRegistryId } = await getPlatformDefaults();
	if (!defaultRegistryId) return null;
	const row = await db.query.registry.findFirst({
		where: eq(registry.registryId, defaultRegistryId),
		columns: { registryId: true, organizationId: true },
	});
	return row && row.organizationId === organizationId ? row.registryId : null;
};

export const withDefaultRegistry = async <T extends ApplicationNested>(
	app: T,
): Promise<T> => {
	if (app.buildRegistryId && app.rollbackRegistryId) return app;
	const fallbackId = await defaultRegistryFor(
		app.environment.project.organizationId,
	);
	if (!fallbackId) return app;
	const ids = registryFallback(app, fallbackId);
	const usesBuild = ids.buildRegistryId !== app.buildRegistryId;
	const usesRollback = ids.rollbackRegistryId !== app.rollbackRegistryId;
	if (!usesBuild && !usesRollback) return app;
	const fallback = await db.query.registry.findFirst({
		where: eq(registry.registryId, fallbackId),
		columns: { password: false },
	});
	if (!fallback) return app;
	return {
		...app,
		...(usesBuild && { buildRegistryId: fallbackId, buildRegistry: fallback }),
		...(usesRollback && {
			rollbackRegistryId: fallbackId,
			rollbackRegistry: fallback,
		}),
	};
};
