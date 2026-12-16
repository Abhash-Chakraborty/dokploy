import type { McpTool } from "./tools";

export type Caller = Parameters<McpTool["run"]>[0];

export const req = (value: unknown, name: string) => {
	if (typeof value !== "string" || !value) {
		throw new Error(`\`${name}\` is required and must be a string`);
	}
	return value;
};

export const opt = (value: unknown) =>
	typeof value === "string" && value ? value : undefined;

/** A string that may be set to empty on purpose, to clear a field. */
export const optAllowEmpty = (value: unknown) =>
	typeof value === "string" ? value : undefined;

export const optBool = (value: unknown) =>
	typeof value === "boolean" ? value : undefined;

export const optNum = (value: unknown, name: string) => {
	if (value === undefined || value === null) return undefined;
	if (typeof value !== "number" || !Number.isFinite(value)) {
		throw new Error(`\`${name}\` must be a number`);
	}
	return value;
};

export const optStrings = (value: unknown, name: string) => {
	if (value === undefined || value === null) return undefined;
	if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
		throw new Error(`\`${name}\` must be an array of strings`);
	}
	return value as string[];
};

export const oneOf = <T extends string>(
	value: unknown,
	name: string,
	allowed: readonly T[],
): T => {
	if (typeof value !== "string" || !allowed.includes(value as T)) {
		throw new Error(`\`${name}\` must be one of ${allowed.join(", ")}`);
	}
	return value as T;
};

/** Drops keys whose value is undefined, so a partial update leaves them alone. */
export const defined = <T extends Record<string, unknown>>(value: T) =>
	Object.fromEntries(
		Object.entries(value).filter(([, item]) => item !== undefined),
	) as Partial<T>;

export const DATABASE_TYPES = [
	"postgres",
	"mysql",
	"mariadb",
	"mongo",
	"redis",
] as const;
export type DatabaseType = (typeof DATABASE_TYPES)[number];

export const SERVICE_TYPES = [
	"application",
	"compose",
	...DATABASE_TYPES,
] as const;
export type ServiceType = (typeof SERVICE_TYPES)[number];

export const ID_KEY: Record<ServiceType, string> = {
	application: "applicationId",
	compose: "composeId",
	postgres: "postgresId",
	mysql: "mysqlId",
	mariadb: "mariadbId",
	mongo: "mongoId",
	redis: "redisId",
};

type Procedure = (input: unknown) => Promise<unknown>;

/**
 * The tRPC router for a service type, untyped because the seven routers share
 * procedure names but not input types. Inputs are still validated by each
 * procedure's own schema, and its permission checks run as usual.
 */
export const routerFor = (caller: Caller, type: ServiceType) =>
	(caller as unknown as Record<string, Record<string, Procedure>>)[
		type
	] as Record<string, Procedure>;

export const serviceTypeSchema = (
	types: readonly string[] = SERVICE_TYPES,
) => ({
	type: "string",
	enum: [...types],
	description:
		"Kind of service the id belongs to, as list_services reports it.",
});

export const serviceArgs = (args: Record<string, unknown>) => {
	const serviceType = oneOf(args.serviceType, "serviceType", SERVICE_TYPES);
	const id = req(args.serviceId, "serviceId");
	return { serviceType, id, input: { [ID_KEY[serviceType]]: id } };
};
