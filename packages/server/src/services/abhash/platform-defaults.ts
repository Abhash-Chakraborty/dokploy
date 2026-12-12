import { z } from "zod";
import { getSetting, setSetting } from "./flags";
import { rememberLogLimits } from "./upkeep/log-limits";

const KEY = "platform.defaults";

const image = z
	.string()
	.trim()
	.min(1)
	.max(255)
	.regex(/^[a-z0-9][a-z0-9._\-/:@]*$/i, "Not an image reference");

// Every value an admin may want to change without a release. Stored as one
// row so a partial save cannot leave the defaults half-updated.
export const platformDefaultsSchema = z.object({
	databaseImages: z
		.object({
			postgres: image.default("postgres:18"),
			mysql: image.default("mysql:8"),
			mariadb: image.default("mariadb:11"),
			// 8.0 refuses to start on Linux 6.19 and newer.
			mongo: image.default("mongo:8.2"),
			redis: image.default("redis:8"),
			libsql: image.default("ghcr.io/tursodatabase/libsql-server:v0.24.32"),
		})
		.prefault({}),
	// Small image used for one-off jobs on a host, such as reading a folder
	// for a backup.
	helperImage: image.default("alpine:3.20"),
	// Only used when Dokploy creates Traefik from scratch; a recreate keeps
	// whatever image the running container has.
	traefikImage: image.optional(),
	refresh: z
		.object({
			liveStatusSeconds: z.number().int().min(2).max(300).default(10),
			listsSeconds: z.number().int().min(5).max(600).default(15),
			logsSeconds: z.number().int().min(1).max(60).default(5),
		})
		.prefault({}),
	fleetProbeTimeoutSeconds: z.number().int().min(3).max(120).default(12),
	// Applied by every Docker cleanup, scheduled or manual, on every server.
	cleanup: z
		.object({
			imageAgeHours: z
				.number()
				.int()
				.min(1)
				.max(24 * 90)
				.default(72),
			buildCacheGb: z.number().int().min(0).max(2048).default(10),
			buildCacheAgeHours: z
				.number()
				.int()
				.min(1)
				.max(24 * 365)
				.default(168),
		})
		.prefault({}),
	// New services get <appName>.<baseDomain> instead of an sslip.io host.
	baseDomain: z
		.string()
		.trim()
		.toLowerCase()
		.regex(
			/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/,
			"Not a domain name",
		)
		.optional(),
	// Builds that run on another server push here when the app names no
	// registry, and rollbacks keep their images here.
	defaultRegistryId: z.string().min(1).optional(),
	// Where a new database goes when the request doesn't name a server.
	defaultDatabaseServerId: z.string().min(1).optional(),
	logs: z
		.object({
			// How long Dokploy keeps its own server log.
			retentionDays: z.number().int().min(1).max(365).default(14),
		})
		.prefault({}),
	// Applied on the next deploy to every service without its own log driver.
	// A size of 0 leaves logging to Docker's own settings.
	containerLogs: z
		.object({
			maxSizeMb: z.number().int().min(0).max(10_240).default(50),
			maxFiles: z.number().int().min(1).max(100).default(3),
		})
		.prefault({}),
});

export type PlatformDefaults = z.infer<typeof platformDefaultsSchema>;

export const getPlatformDefaults = async (): Promise<PlatformDefaults> => {
	// Also read during first-time setup (Traefik), before the database exists.
	const stored = await getSetting<unknown>(KEY, {}).catch(() => ({}));
	const parsed = platformDefaultsSchema.safeParse(stored ?? {});
	const value = parsed.success ? parsed.data : platformDefaultsSchema.parse({});
	rememberLogLimits(value.containerLogs);
	return value;
};

export const savePlatformDefaults = async (
	value: PlatformDefaults,
	updatedBy?: string,
) => {
	const parsed = platformDefaultsSchema.parse(value);
	await setSetting(KEY, parsed, updatedBy);
	rememberLogLimits(parsed.containerLogs);
};
