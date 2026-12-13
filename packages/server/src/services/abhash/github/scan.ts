import micromatch from "micromatch";
import { analyzeCompose, missingEnv } from "../compose/analysis";
import {
	detectFramework,
	envExampleKeys,
	exposedPort,
	type Framework,
	installationClient,
	type Provider,
} from "./hub";

export type UnitKind = "compose" | "dockerfile" | "railpack" | "library";

export type WorkspaceTool = "pnpm" | "npm" | "yarn" | "bun";

export type Workspace = {
	packageManager: WorkspaceTool;
	turbo: boolean;
	nx: boolean;
};

export type UnitBuild = {
	buildType: "dockerfile" | "railpack";
	/** The folder Dokploy builds from, with a leading slash. */
	buildPath: string;
	dockerfile: string | null;
	dockerContextPath: string | null;
	composePath: string | null;
	watchPaths: string[];
	buildCommand: string | null;
	startCommand: string | null;
	/** Railpack picks the Nx project itself when this is set. */
	nxProject: string | null;
};

export type ServiceUnit = {
	id: string;
	name: string;
	/** Folder relative to the repository root, "" for the root. */
	path: string;
	kind: UnitKind;
	framework: Framework | null;
	port: number | null;
	envKeys: string[];
	reason: string;
	packageName: string | null;
	file: string | null;
	composeServices: number | null;
	compose: ComposeSummary | null;
	/** Folders of the workspace packages this one uses, nearest first. */
	dependsOn: string[];
	/** Names of the apps that use this library. */
	usedBy: string[];
	selected: boolean;
	note: string | null;
	build: UnitBuild | null;
};

export type ComposeSummary = {
	web: { service: string; port: number }[];
	env: { key: string; value: string; required: boolean }[];
	warnings: string[];
};

export type EnvHint = {
	unitId: string;
	key: string;
	/** `{{ref}}` stands for the internal name of the service with that ref. */
	value: string;
	ref: string;
	reason: string;
};

export type RepositoryScan = {
	units: ServiceUnit[];
	workspace: Workspace | null;
	hints: EnvHint[];
	truncated: boolean;
	fileCount: number;
};

export const MAX_DEPTH = 4;
const MAX_READS = 120;
const MAX_FILE_BYTES = 512 * 1024;

const SKIP_DIRS = new Set([
	"node_modules",
	".git",
	"vendor",
	"dist",
	"build",
	".next",
	".nuxt",
	".output",
	".svelte-kit",
	".turbo",
	".cache",
	".vercel",
	".yarn",
	".pnpm-store",
	"bower_components",
	"target",
	"out",
	"coverage",
	"__pycache__",
	".venv",
	"venv",
	".idea",
	".vscode",
]);

// Folders whose manifests are samples rather than services, unless a
// workspace lists them.
const SAMPLE_DIRS = new Set([
	"examples",
	"example",
	"fixtures",
	"__fixtures__",
	"__tests__",
	"testdata",
	"test",
	"tests",
	"templates",
]);

const COMPOSE_FILES = [
	"compose.yaml",
	"compose.yml",
	"docker-compose.yaml",
	"docker-compose.yml",
];

const ENV_EXAMPLES = [".env.example", ".env.sample"];

const LOCKFILES = [
	"pnpm-lock.yaml",
	"package-lock.json",
	"yarn.lock",
	"bun.lock",
	"bun.lockb",
];

const SERVER_DEPS = new Set([
	"express",
	"fastify",
	"hono",
	"koa",
	"elysia",
	"@hapi/hapi",
	"@nestjs/core",
	"next",
	"nuxt",
	"astro",
	"@sveltejs/kit",
	"@remix-run/node",
	"@remix-run/serve",
	"@tanstack/react-start",
	"vite",
]);

const FRONTEND = new Set([
	"Next.js",
	"Nuxt",
	"Remix",
	"SvelteKit",
	"Astro",
	"Angular",
	"Vite",
	"Static site",
]);

const BACKEND = new Set([
	"Express",
	"Fastify",
	"Hono",
	"NestJS",
	"FastAPI",
	"Django",
	"Flask",
	"Go",
	"Rails",
	"Laravel",
]);

const folderOf = (path: string) => {
	const at = path.lastIndexOf("/");
	return at === -1 ? "" : path.slice(0, at);
};

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

const join = (folder: string, name: string) =>
	folder ? `${folder}/${name}` : name;

const depth = (folder: string) => (folder ? folder.split("/").length : 0);

const isInside = (path: string, folder: string) =>
	folder === "" || path === folder || path.startsWith(`${folder}/`);

const parseJson = (text: string | null): Record<string, unknown> | null => {
	try {
		const value = text ? JSON.parse(text) : null;
		return value && typeof value === "object" && !Array.isArray(value)
			? value
			: null;
	} catch {
		return null;
	}
};

const record = (value: unknown): Record<string, string> =>
	value && typeof value === "object" ? (value as Record<string, string>) : {};

const normalizePattern = (pattern: string) =>
	pattern
		.trim()
		.replace(/^["']|["']$/g, "")
		.replace(/^\.\//, "")
		.replace(/\/+$/, "");

/** The `packages:` list of pnpm-workspace.yaml, read without a YAML parser. */
export const pnpmWorkspacePatterns = (text: string): string[] => {
	const out: string[] = [];
	let inPackages = false;
	for (const raw of text.split("\n")) {
		const line = raw.replace(/\s+#.*$/, "");
		if (!line.trim() || line.trim().startsWith("#")) continue;
		if (/^\S/.test(line)) {
			inPackages = /^packages\s*:/.test(line);
			const inline = /^packages\s*:\s*\[(.*)\]/.exec(line);
			if (inline?.[1])
				out.push(...inline[1].split(",").map(normalizePattern).filter(Boolean));
			continue;
		}
		const item = /^\s+-\s*(.+)$/.exec(line);
		if (inPackages && item?.[1]) out.push(normalizePattern(item[1]));
	}
	return out;
};

const packageJsonWorkspaces = (pkg: Record<string, unknown> | null) => {
	const ws = pkg?.workspaces as unknown;
	const nested = (ws as { packages?: unknown } | null)?.packages;
	const list: unknown[] = Array.isArray(ws)
		? ws
		: Array.isArray(nested)
			? nested
			: [];
	return list.filter((p): p is string => typeof p === "string");
};

/** Counts the top-level keys under `services:` in a Compose file. */
export const composeServiceCount = (text: string): number =>
	composeOutline(text).services;

const composeOutline = (text: string) => {
	let services = 0;
	let childIndent: number | null = null;
	let inServices = false;
	const contexts: string[] = [];
	for (const raw of text.split("\n")) {
		if (!raw.trim() || raw.trim().startsWith("#")) continue;
		const indent = raw.length - raw.trimStart().length;
		if (indent === 0) {
			inServices = /^services\s*:\s*$/.test(raw);
			childIndent = null;
			continue;
		}
		if (!inServices) continue;
		if (childIndent === null) childIndent = indent;
		if (indent === childIndent && /^\s+["']?[\w.-]+["']?\s*:/.test(raw))
			services++;
		const build = /^\s+(?:build|context)\s*:\s*["']?([^"'\s{]+)["']?\s*$/.exec(
			raw,
		);
		if (build?.[1]) contexts.push(build[1]);
	}
	return { services, contexts };
};

const resolveRelative = (folder: string, rel: string) => {
	const parts = folder ? folder.split("/") : [];
	for (const seg of rel.split("/")) {
		if (!seg || seg === ".") continue;
		if (seg === "..") parts.pop();
		else parts.push(seg);
	}
	return parts.join("/");
};

/** The sources of COPY and ADD lines that copy from the build context. */
export const dockerfileSources = (text: string): string[] => {
	const out: string[] = [];
	for (const line of text.replace(/\\\n/g, " ").split("\n")) {
		const match = /^\s*(?:COPY|ADD)\s+(.+)$/i.exec(line);
		if (!match?.[1]) continue;
		const args = match[1].trim();
		if (args.startsWith("[")) continue;
		const tokens = args.split(/\s+/);
		if (tokens.some((t) => /^--from=/i.test(t))) continue;
		const paths = tokens.filter((t) => !t.startsWith("--"));
		out.push(...paths.slice(0, -1));
	}
	return out;
};

const unscoped = (name: string) => name.replace(/^@[^/]+\//, "");

const slug = (name: string) =>
	name
		.toLowerCase()
		.replace(/[^a-z0-9._-]+/g, "-")
		.replace(/^-+|-+$/g, "") || "app";

type Pkg = {
	folder: string;
	name: string;
	json: Record<string, unknown> | null;
	text: string | null;
	nxType: "application" | "library" | null;
};

type Commands = { build: string | null; start: string | null };

/**
 * Build and start commands for one workspace package, run from the root so
 * the root lockfile and the packages it links are there.
 */
export const workspaceCommands = (
	ws: Workspace,
	pkgName: string,
	scripts: Record<string, string>,
): Commands => {
	const turboBuild = {
		pnpm: `pnpm turbo run build --filter=${pkgName}`,
		npm: `npx turbo run build --filter=${pkgName}`,
		yarn: `yarn turbo run build --filter=${pkgName}`,
		bun: `bunx turbo run build --filter=${pkgName}`,
	}[ws.packageManager];
	const run = (script: string, withDeps = false) =>
		({
			pnpm: `pnpm --filter ${pkgName}${withDeps ? "..." : ""} run ${script}`,
			npm: `npm run ${script} --workspace=${pkgName}`,
			yarn: `yarn workspace ${pkgName} run ${script}`,
			bun: `bun run --filter ${pkgName} ${script}`,
		})[ws.packageManager];
	return {
		build: scripts.build ? (ws.turbo ? turboBuild : run("build", true)) : null,
		start: scripts.start ? run("start") : null,
	};
};

/** Glob patterns that redeploy a service when files under them change. */
export const watchPathsFor = (
	folder: string,
	dependsOn: string[],
	lockfiles: string[],
): string[] =>
	folder
		? [
				`${folder}/**`,
				...dependsOn.filter((d) => d !== folder).map((d) => `${d}/**`),
				...lockfiles,
			]
		: [];

/**
 * Everything in a repository that can run on its own, from the list of its
 * file paths. `readFile` returns null for files it can't or won't read.
 */
const TEST_FOLDER =
	/(^|\/)(tests?|__tests__|e2e|[\w-]+-e2e|cypress|playwright|\.devcontainer)(\/|$)/;

const MOBILE_DEPS = new Set(["expo", "react-native", "@capacitor/core"]);

export const findServices = async (
	paths: string[],
	readFile: (path: string) => Promise<string | null>,
	options: { repoName?: string } = {},
): Promise<Omit<RepositoryScan, "truncated" | "fileCount">> => {
	const repoName = options.repoName ?? "app";
	const files = paths.filter((p) => {
		const segments = p.split("/");
		if (segments.length - 1 > MAX_DEPTH) return false;
		return !segments.slice(0, -1).some((s) => SKIP_DIRS.has(s));
	});
	const fileSet = new Set(files);
	const folders = new Map<string, Map<string, string>>();
	for (const file of files) {
		const folder = folderOf(file);
		const names = folders.get(folder) ?? new Map<string, string>();
		names.set(baseName(file).toLowerCase(), baseName(file));
		folders.set(folder, names);
	}
	const has = (folder: string, name: string) =>
		folders.get(folder)?.has(name.toLowerCase()) ?? false;
	const real = (folder: string, name: string) =>
		join(folder, folders.get(folder)?.get(name.toLowerCase()) ?? name);
	const existsAt = (path: string) =>
		fileSet.has(path) || files.some((f) => f.startsWith(`${path}/`));

	let reads = 0;
	const cache = new Map<string, Promise<string | null>>();
	const read = (path: string) => {
		const hit = cache.get(path);
		if (hit) return hit;
		const pending =
			reads++ < MAX_READS ? readFile(path).catch(() => null) : null;
		const value = pending ?? Promise.resolve(null);
		cache.set(path, value);
		return value;
	};

	const rootPkgText = has("", "package.json")
		? await read("package.json")
		: null;
	const rootPkg = parseJson(rootPkgText);
	const pnpmText = has("", "pnpm-workspace.yaml")
		? await read("pnpm-workspace.yaml")
		: null;
	const nx = has("", "nx.json");
	const turbo = has("", "turbo.json");
	let patterns: string[] = pnpmText
		? pnpmWorkspacePatterns(pnpmText)
		: packageJsonWorkspaces(rootPkg).map(normalizePattern);

	const nxFolders = nx
		? [...folders.keys()].filter((f) => f && has(f, "project.json"))
		: [];
	if (patterns.length === 0 && nxFolders.length > 0) patterns = nxFolders;

	const lockfiles = LOCKFILES.filter((f) => has("", f));
	const declaredPm = String(rootPkg?.packageManager ?? "").split("@")[0];
	const packageManager: WorkspaceTool =
		pnpmText || has("", "pnpm-lock.yaml") || declaredPm === "pnpm"
			? "pnpm"
			: has("", "bun.lock") || has("", "bun.lockb") || declaredPm === "bun"
				? "bun"
				: has("", "yarn.lock") || declaredPm === "yarn"
					? "yarn"
					: "npm";
	const workspace: Workspace | null =
		patterns.length > 0 ? { packageManager, turbo, nx } : null;

	const positive = patterns.filter((p) => !p.startsWith("!"));
	const negative = patterns
		.filter((p) => p.startsWith("!"))
		.map((p) => normalizePattern(p.slice(1)));
	const pkgFolders = workspace
		? [...folders.keys()].filter(
				(f) =>
					f &&
					(has(f, "package.json") || (nx && has(f, "project.json"))) &&
					micromatch.isMatch(f, positive) &&
					!(negative.length && micromatch.isMatch(f, negative)),
			)
		: [];

	const pkgs: Pkg[] = await Promise.all(
		pkgFolders.map(async (folder) => {
			const text = has(folder, "package.json")
				? await read(join(folder, "package.json"))
				: null;
			const json = parseJson(text);
			const project =
				nx && has(folder, "project.json")
					? parseJson(await read(join(folder, "project.json")))
					: null;
			const nxType =
				project?.projectType === "application" ||
				project?.projectType === "library"
					? project.projectType
					: null;
			const name =
				(typeof json?.name === "string" && json.name) ||
				(typeof project?.name === "string" && project.name) ||
				baseName(folder);
			return { folder, name, json, text, nxType };
		}),
	);
	const byName = new Map(pkgs.map((p) => [p.name, p]));
	const workspaceDeps = (pkg: Pkg) =>
		[
			...Object.keys(record(pkg.json?.dependencies)),
			...Object.keys(record(pkg.json?.devDependencies)),
		]
			.map((d) => byName.get(d))
			.filter((d): d is Pkg => !!d && d !== pkg);
	const transitiveDeps = (pkg: Pkg) => {
		const seen = new Set<Pkg>();
		const walk = (p: Pkg) => {
			for (const dep of workspaceDeps(p)) {
				if (seen.has(dep) || dep === pkg) continue;
				seen.add(dep);
				walk(dep);
			}
		};
		walk(pkg);
		return [...seen].map((p) => p.folder);
	};
	const directUsers = new Map<string, Pkg[]>();
	for (const pkg of pkgs)
		for (const dep of workspaceDeps(pkg))
			directUsers.set(dep.folder, [
				...(directUsers.get(dep.folder) ?? []),
				pkg,
			]);

	const isApp = (pkg: Pkg) => {
		if (TEST_FOLDER.test(pkg.folder) || /-e2e$/.test(pkg.name)) return false;
		if (pkg.nxType) return pkg.nxType === "application";
		const scripts = record(pkg.json?.scripts);
		const deps = [
			...Object.keys(record(pkg.json?.dependencies)),
			...Object.keys(record(pkg.json?.devDependencies)),
		];
		const runnable = !!(scripts.start || scripts.dev || scripts.build);
		const framework = detectFramework({ "package.json": pkg.text });
		const serves = !!framework || deps.some((d) => SERVER_DEPS.has(d));
		const exportsCode = !!(
			pkg.json?.exports ||
			pkg.json?.types ||
			pkg.json?.typings
		);
		const usedByOthers = (directUsers.get(pkg.folder)?.length ?? 0) > 0;
		if (scripts.start && serves) return true;
		return runnable && serves && !exportsCode && !usedByOthers;
	};

	const units: ServiceUnit[] = [];
	const claimed = new Set<string>();

	const frameworkAt = async (folder: string) => {
		const manifests = [
			"package.json",
			"requirements.txt",
			"pyproject.toml",
			"Gemfile",
			"composer.json",
			"go.mod",
			"index.html",
		].filter((m) => has(folder, m));
		const entries = await Promise.all(
			manifests.map(
				async (m) =>
					[
						m,
						m === "go.mod" || m === "index.html"
							? null
							: await read(real(folder, m)),
					] as const,
			),
		);
		return detectFramework(Object.fromEntries(entries));
	};
	const envKeysAt = async (folder: string) => {
		const name = ENV_EXAMPLES.find((n) => has(folder, n));
		const text = name ? await read(real(folder, name)) : null;
		return text ? envExampleKeys(text) : [];
	};
	const base = (
		folder: string,
		kind: UnitKind,
		reason: string,
	): ServiceUnit => ({
		id: `${kind}:${folder || "."}`,
		name: folder ? baseName(folder) : repoName,
		path: folder,
		kind,
		framework: null,
		port: null,
		envKeys: [],
		reason,
		packageName: null,
		file: null,
		composeServices: null,
		compose: null,
		dependsOn: [],
		usedBy: [],
		selected: true,
		note: null,
		build: null,
	});
	const emptyBuild = (): UnitBuild => ({
		buildType: "railpack",
		buildPath: "/",
		dockerfile: null,
		dockerContextPath: null,
		composePath: null,
		watchPaths: [],
		buildCommand: null,
		startCommand: null,
		nxProject: null,
	});

	const composeContexts: { folder: string; file: string; context: string }[] =
		[];
	for (const folder of folders.keys()) {
		const name = COMPOSE_FILES.find((f) => has(folder, f));
		if (!name) continue;
		const file = real(folder, name);
		const text = await read(file);
		const exampleName = ENV_EXAMPLES.find((n) => has(folder, n));
		const envExample = exampleName
			? ((await read(real(folder, exampleName))) ?? undefined)
			: undefined;
		const analysis = text
			? analyzeCompose(text, { envExample, composePath: file })
			: null;
		const outline =
			analysis && !analysis.error
				? {
						services: analysis.services.length,
						contexts: analysis.services.flatMap((svc) =>
							svc.build?.context ? [svc.build.context] : [],
						),
					}
				: text
					? composeOutline(text)
					: { services: 0, contexts: [] };
		for (const context of outline.contexts)
			composeContexts.push({
				folder,
				file,
				context: resolveRelative(folder, context),
			});
		const unit = base(folder, "compose", `Found ${file}.`);
		unit.file = file;
		unit.composeServices = text ? outline.services : null;
		unit.envKeys = await envKeysAt(folder);
		if (analysis && !analysis.error) {
			const env = missingEnv(analysis, "");
			unit.envKeys = env.map((v) => v.key);
			unit.compose = {
				web: analysis.suggestedDomains,
				env: env.map((v) => ({
					key: v.key,
					value: v.default ?? "",
					required: v.required,
				})),
				warnings: analysis.warnings.map((w) => w.message),
			};
		}
		unit.build = {
			...emptyBuild(),
			buildType: "dockerfile",
			composePath: `./${file}`,
			watchPaths: folder ? [`${folder}/**`] : [],
		};
		units.push(unit);
	}

	const pkgAt = new Map(pkgs.map((p) => [p.folder, p]));
	const workspaceFolderOf = (folder: string) =>
		pkgs.find((p) => isInside(folder, p.folder))?.folder ?? null;

	for (const folder of folders.keys()) {
		if (!has(folder, "Dockerfile")) continue;
		const file = real(folder, "Dockerfile");
		const text = await read(file);
		const pkg = pkgAt.get(folder);
		const inWorkspace = !!folder && workspaceFolderOf(folder) !== null;
		const sources = text ? dockerfileSources(text) : [];
		const needsRoot =
			!!folder &&
			(inWorkspace ||
				sources.some((src) => {
					const clean = src.replace(/^\.\//, "").replace(/\/+$/, "");
					if (!clean || clean === "." || /[*?[]/.test(clean)) return false;
					return existsAt(clean) && !existsAt(join(folder, clean));
				}));
		const unit = base(folder, "dockerfile", `Found ${file}.`);
		unit.file = file;
		unit.port = text ? exposedPort(text) : null;
		unit.framework = await frameworkAt(folder);
		unit.envKeys = await envKeysAt(folder);
		if (pkg) {
			unit.packageName = pkg.name;
			unit.name = unscoped(pkg.name);
			unit.dependsOn = transitiveDeps(pkg);
		}
		unit.build = {
			...emptyBuild(),
			buildType: "dockerfile",
			dockerfile: file,
			dockerContextPath: folder ? (needsRoot ? "." : folder) : null,
			watchPaths: watchPathsFor(
				folder,
				unit.dependsOn,
				needsRoot ? lockfiles : [],
			),
		};
		if (needsRoot)
			unit.reason = `Found ${file}. It builds from the repository root because it copies files from there.`;
		units.push(unit);
		claimed.add(folder);
	}

	for (const pkg of pkgs) {
		if (claimed.has(pkg.folder)) continue;
		claimed.add(pkg.folder);
		const app = isApp(pkg);
		const unit = base(pkg.folder, app ? "railpack" : "library", "");
		unit.name = unscoped(pkg.name);
		unit.packageName = pkg.name;
		unit.framework = await frameworkAt(pkg.folder);
		unit.dependsOn = transitiveDeps(pkg);
		if (!app) {
			unit.reason = "A shared package. Apps that use it build it themselves.";
			unit.selected = false;
			units.push(unit);
			continue;
		}
		unit.envKeys = await envKeysAt(pkg.folder);
		const scripts = record(pkg.json?.scripts);
		const useNx = nx && !!workspace && (pkg.nxType !== null || !scripts.start);
		const commands =
			workspace && !useNx
				? workspaceCommands(workspace, pkg.name, scripts)
				: { build: null, start: null };
		unit.build = {
			...emptyBuild(),
			buildCommand: commands.build,
			startCommand: commands.start,
			nxProject: useNx ? pkg.name : null,
			watchPaths: watchPathsFor(pkg.folder, unit.dependsOn, lockfiles),
		};
		unit.reason = useNx
			? `Nx project ${pkg.name}. Railpack builds it from the repository root.`
			: `Workspace app ${pkg.name}. It builds from the repository root with the shared lockfile.`;
		if (!scripts.start && !useNx)
			unit.note = "No start script. Add a start command under Build.";
		units.push(unit);
	}

	const isSample = (folder: string) =>
		folder.split("/").some((s) => SAMPLE_DIRS.has(s));
	const standaloneManifest = async (folder: string) => {
		if (has(folder, "package.json")) {
			const json = parseJson(await read(real(folder, "package.json")));
			const scripts = record(json?.scripts);
			if (scripts.start || scripts.build) return true;
		}
		return [
			"requirements.txt",
			"pyproject.toml",
			"go.mod",
			"Gemfile",
			"composer.json",
			"Cargo.toml",
		].some((m) => has(folder, m));
	};
	const standalone = [...folders.keys()]
		.filter(
			(f) =>
				!claimed.has(f) &&
				!isSample(f) &&
				!(workspace && f === "") &&
				workspaceFolderOf(f) === null,
		)
		.sort((a, b) => depth(a) - depth(b));
	const appFolders: string[] = [];
	for (const folder of standalone) {
		if (appFolders.some((a) => isInside(folder, a))) continue;
		if (
			units.some(
				(u) => u.kind !== "compose" && isInside(folder, u.path) && u.path,
			)
		)
			continue;
		const isRootStatic =
			folder === "" && has("", "index.html") && !has("", "package.json");
		if (!(await standaloneManifest(folder)) && !isRootStatic) continue;
		appFolders.push(folder);
		const unit = base(
			folder,
			"railpack",
			folder
				? `An app in ${folder}. Railpack builds that folder on its own.`
				: "No Dockerfile, so Railpack detects the stack and builds it.",
		);
		unit.framework = await frameworkAt(folder);
		unit.envKeys = await envKeysAt(folder);
		unit.build = {
			...emptyBuild(),
			buildPath: folder ? `/${folder}` : "/",
			watchPaths: watchPathsFor(folder, [], []),
		};
		units.push(unit);
	}

	if (units.length === 0 && !workspace) {
		const unit = base(
			"",
			"railpack",
			"No Dockerfile, so Railpack detects the stack and builds it.",
		);
		unit.framework = await frameworkAt("");
		unit.envKeys = await envKeysAt("");
		unit.build = emptyBuild();
		units.push(unit);
	}

	for (const unit of units) {
		if (unit.kind !== "library") continue;
		unit.usedBy = units
			.filter((u) => u.kind !== "library" && u.dependsOn.includes(unit.path))
			.map((u) => u.name);
		const pkg = pkgs.find((p) => p.folder === unit.path);
		const deps = Object.keys({
			...record(pkg?.json?.dependencies),
			...record(pkg?.json?.devDependencies),
		});
		unit.note = deps.some((d) => MOBILE_DEPS.has(d))
			? "Mobile app, built for phones rather than a server"
			: TEST_FOLDER.test(unit.path) || /-e2e$/.test(pkg?.name ?? "")
				? "Tests, not a service"
				: unit.usedBy.length
					? `Library, used by ${unit.usedBy.join(", ")}`
					: "Library";
	}

	for (const unit of units) {
		if (unit.kind === "library" || !TEST_FOLDER.test(unit.path)) continue;
		unit.selected = false;
		unit.note = "Tests, not a service";
	}

	for (const stack of units.filter((u) => u.kind === "compose")) {
		const many = (stack.composeServices ?? 0) > 1;
		const covered = new Set(
			composeContexts
				.filter((c) => c.folder === stack.path)
				.map((c) => c.context),
		);
		for (const unit of units) {
			if (unit.kind !== "dockerfile") continue;
			if (covered.has(unit.path) && unit.path !== stack.path) {
				unit.selected = false;
				unit.note = `Built by ${stack.file}`;
			}
			if (unit.path === stack.path) {
				unit.selected = !many;
				stack.selected = many;
				if (many) unit.note = `${stack.file} runs this with the rest`;
			}
		}
	}

	const used = new Map<string, number>();
	for (const unit of units) {
		const name = slug(unit.name);
		const n = (used.get(name) ?? 0) + 1;
		used.set(name, n);
		unit.name = n === 1 ? name : `${name}-${n}`;
	}

	units.sort(
		(a, b) =>
			Number(a.kind === "library") - Number(b.kind === "library") ||
			depth(a.path) - depth(b.path) ||
			a.path.localeCompare(b.path),
	);

	return { units, workspace, hints: serviceHints(units) };
};

const API_NAME = /(^|[-_.])(api|server|backend)([-_.]|$)/i;
const PUBLIC_PREFIX = /^(NEXT_PUBLIC_|VITE_|PUBLIC_|NUXT_PUBLIC_|REACT_APP_)/;

/** Suggests how a web app reaches an API app in the same repository. */
export const serviceHints = (units: ServiceUnit[]): EnvHint[] => {
	const apps = units.filter((u) => u.selected && u.kind !== "library");
	const api = apps.find(
		(u) =>
			u.kind !== "compose" &&
			(API_NAME.test(u.name) || (u.framework && BACKEND.has(u.framework.name))),
	);
	if (!api) return [];
	return apps
		.filter(
			(u) =>
				u !== api &&
				u.kind !== "compose" &&
				!!u.framework &&
				FRONTEND.has(u.framework.name),
		)
		.map((web) => {
			const key =
				web.envKeys.find(
					(k) => /(API|BACKEND|SERVER)_URL$/.test(k) && !PUBLIC_PREFIX.test(k),
				) ?? "API_URL";
			return {
				unitId: web.id,
				key,
				ref: api.name,
				value: `http://{{${api.name}}}:${api.port ?? 3000}`,
				reason: `${web.name} can reach ${api.name} by its internal name. Browsers can't, so public variables still need its domain.`,
			};
		});
};

/** Replaces `{{ref}}` with the internal name of the service created for it. */
export const resolveServiceRefs = (
	env: string,
	names: Record<string, string>,
): string =>
	env.replace(
		/(?<!\$)\{\{\s*([\w.-]+)\s*\}\}/g,
		(whole, ref: string) => names[ref] ?? whole,
	);

/** Railpack reads these from the app's variables when it plans the build. */
export const railpackEnvLines = (
	build: Pick<UnitBuild, "buildCommand" | "startCommand" | "nxProject">,
	env: string,
): string[] => {
	const defined = new Set(
		env.split("\n").map((l) =>
			l
				.trim()
				.replace(/^export\s+/, "")
				.split("=")[0]
				?.trim(),
		),
	);
	const lines: string[] = [];
	const add = (key: string, value: string | null) => {
		if (value?.trim() && !defined.has(key))
			lines.push(`${key}=${value.trim()}`);
	};
	add("RAILPACK_BUILD_CMD", build.buildCommand);
	add("RAILPACK_START_CMD", build.startCommand);
	add("RAILPACK_NX_APP", build.nxProject);
	return lines;
};

type TreeEntry = { path?: string; type?: string; sha?: string; size?: number };

const TREE_TTL_MS = 3 * 60_000;
const MAX_SUBTREES = 25;
const scanCache = new Map<string, { at: number; value: RepositoryScan }>();

export const forgetScanCache = () => scanCache.clear();

/**
 * Reads the whole file tree in one call and finds the services in it. When
 * GitHub truncates a very large tree, each top-level folder is read on its own.
 */
export const scanRepository = async (
	p: Provider,
	owner: string,
	repo: string,
	branch: string,
	options: { refresh?: boolean } = {},
): Promise<RepositoryScan> => {
	const key = `${p.githubId}:${owner}/${repo}@${branch}`.toLowerCase();
	const hit = scanCache.get(key);
	if (!options.refresh && hit && Date.now() - hit.at < TREE_TTL_MS)
		return hit.value;

	const client = installationClient(p);
	const getTree = async (sha: string, recursive: boolean) =>
		(
			await client.rest.git.getTree({
				owner,
				repo,
				tree_sha: sha,
				...(recursive ? { recursive: "1" } : {}),
			})
		).data as { tree: TreeEntry[]; truncated: boolean };

	const blobs = new Map<string, { sha: string; size: number }>();
	const addBlobs = (entries: TreeEntry[], prefix = "") => {
		for (const e of entries)
			if (e.type === "blob" && e.path && e.sha)
				blobs.set(prefix + e.path, { sha: e.sha, size: e.size ?? 0 });
	};

	const full = await getTree(branch, true);
	let truncated = full.truncated;
	if (!truncated) addBlobs(full.tree);
	else {
		const top = await getTree(branch, false);
		addBlobs(top.tree);
		const allDirs = top.tree.filter(
			(e) => e.type === "tree" && e.path && !SKIP_DIRS.has(e.path),
		);
		const dirs = allDirs.slice(0, MAX_SUBTREES);
		const subtrees = await Promise.all(
			dirs.map(async (d) => {
				const sub = await getTree(d.sha ?? "", true).catch(() => null);
				if (sub) addBlobs(sub.tree, `${d.path}/`);
				return sub ? sub.truncated : true;
			}),
		);
		truncated = subtrees.some(Boolean) || allDirs.length > dirs.length;
	}

	const readFile = async (path: string) => {
		const blob = blobs.get(path);
		if (!blob || blob.size > MAX_FILE_BYTES) return null;
		const { data } = await client.rest.git.getBlob({
			owner,
			repo,
			file_sha: blob.sha,
		});
		return data.encoding === "base64"
			? Buffer.from(data.content, "base64").toString("utf8")
			: data.content;
	};

	const found = await findServices([...blobs.keys()], readFile, {
		repoName: repo,
	});
	const value: RepositoryScan = {
		...found,
		truncated,
		fileCount: blobs.size,
	};
	scanCache.set(key, { at: Date.now(), value });
	return value;
};
