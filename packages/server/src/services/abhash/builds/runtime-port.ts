export const DEFAULT_APP_PORT = 3000;
export const STATIC_APP_PORT = 80;

// Buildpack images start the app on whatever port its framework picks (Express 3333,
// Caddy 80, Next 3000) unless PORT is set, so these get PORT the way Railway and Render do.
// Dockerfile and image sources choose their own port; the static builder runs nginx on 80.
const PORT_BUILD_TYPES = new Set([
	"railpack",
	"nixpacks",
	"heroku_buildpacks",
	"paketo_buildpacks",
]);

export interface RuntimePortSource {
	sourceType: string | null;
	buildType: string | null;
	domains?: {
		port: number | null;
		domainType?: string | null;
		createdAt?: string | null;
	}[];
}

export const injectsRuntimePort = ({
	sourceType,
	buildType,
}: Pick<RuntimePortSource, "sourceType" | "buildType">): boolean =>
	sourceType !== "docker" && !!buildType && PORT_BUILD_TYPES.has(buildType);

export const runtimePortFor = (app: RuntimePortSource): number | null => {
	if (!injectsRuntimePort(app)) return null;
	const first = [...(app.domains ?? [])]
		.filter((d) => !d.domainType || d.domainType === "application")
		.sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""))[0];
	return first?.port || DEFAULT_APP_PORT;
};

export const hasPortVariable = (env: string[]): boolean =>
	env.some((line) => line.split("=", 1)[0]?.trim() === "PORT");

export const envTextDefinesPort = (env: string | null | undefined): boolean =>
	/^\s*(export\s+)?PORT\s*=/m.test(env ?? "");

export const withRuntimePort = (
	env: string[],
	app: RuntimePortSource,
): string[] => {
	const port = runtimePortFor(app);
	if (port === null || hasPortVariable(env)) return env;
	return [...env, `PORT=${port}`];
};

export const defaultDomainPort = (
	app: Pick<RuntimePortSource, "sourceType" | "buildType">,
): number =>
	app.sourceType !== "docker" && app.buildType === "static"
		? STATIC_APP_PORT
		: DEFAULT_APP_PORT;
