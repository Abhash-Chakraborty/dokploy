import {
	composeServiceCount,
	dockerfileSources,
	findServices,
	forgetScanCache,
	pnpmWorkspacePatterns,
	railpackEnvLines,
	resolveServiceRefs,
	scanRepository,
	watchPathsFor,
	workspaceCommands,
} from "@dokploy/server/services/abhash/github/scan";
import { beforeEach, describe, expect, it, vi } from "vitest";

const gh = vi.hoisted(() => ({
	trees: {} as Record<
		string,
		{
			tree: { path: string; type: string; sha: string; size?: number }[];
			truncated: boolean;
		}
	>,
	blobs: {} as Record<string, string>,
	calls: { getTree: 0, getBlob: 0 },
}));

vi.mock("octokit", () => ({
	Octokit: class {
		rest = {
			git: {
				getTree: async ({
					tree_sha,
					recursive,
				}: {
					tree_sha: string;
					recursive?: string;
				}) => {
					gh.calls.getTree++;
					const tree = gh.trees[`${tree_sha}${recursive ? ":r" : ""}`];
					if (!tree) throw new Error("Not Found");
					return { data: tree };
				},
				getBlob: async ({ file_sha }: { file_sha: string }) => {
					gh.calls.getBlob++;
					return {
						data: {
							encoding: "base64",
							content: Buffer.from(gh.blobs[file_sha] ?? "").toString("base64"),
						},
					};
				},
			},
		};
	},
}));

const repo = (files: Record<string, string>) => ({
	paths: Object.keys(files),
	read: async (path: string) => files[path] ?? null,
});

const scan = (files: Record<string, string>, repoName = "acme") => {
	const r = repo(files);
	return findServices(r.paths, r.read, { repoName });
};

const pkg = (body: Record<string, unknown>) => JSON.stringify(body);

const turboMonorepo = {
	"package.json": pkg({
		name: "acme",
		private: true,
		packageManager: "pnpm@9.0.0",
	}),
	"pnpm-workspace.yaml": 'packages:\n  - "apps/*"\n  - "packages/*"\n',
	"pnpm-lock.yaml": "",
	"turbo.json": "{}",
	"apps/web/package.json": pkg({
		name: "@acme/web",
		scripts: { dev: "next dev", build: "next build", start: "next start" },
		dependencies: { next: "15", react: "19", "@acme/ui": "workspace:*" },
	}),
	"apps/web/.env.example": "API_URL=\nNEXT_PUBLIC_SITE=\n",
	"apps/api/package.json": pkg({
		name: "@acme/api",
		scripts: { build: "tsc", start: "node dist/index.js" },
		dependencies: { express: "4", "@acme/db": "workspace:*" },
	}),
	"apps/api/src/index.ts": "",
	"packages/ui/package.json": pkg({
		name: "@acme/ui",
		exports: { ".": "./src/index.ts" },
		scripts: { build: "tsup" },
		dependencies: { react: "19" },
		devDependencies: { vite: "6" },
	}),
	"packages/db/package.json": pkg({
		name: "@acme/db",
		main: "./src/index.ts",
		scripts: { build: "tsc" },
		dependencies: { "@acme/config": "workspace:*" },
	}),
	"packages/config/package.json": pkg({ name: "@acme/config" }),
	"node_modules/next/package.json": pkg({ name: "next" }),
};

describe("findServices: pnpm and Turborepo", () => {
	it("finds the two apps and marks shared packages as libraries", async () => {
		const { units, workspace } = await scan(turboMonorepo);
		expect(workspace).toEqual({
			packageManager: "pnpm",
			turbo: true,
			nx: false,
		});
		const byName = Object.fromEntries(units.map((u) => [u.name, u]));
		expect(byName.web).toMatchObject({
			kind: "railpack",
			path: "apps/web",
			selected: true,
			framework: { name: "Next.js" },
			envKeys: ["API_URL", "NEXT_PUBLIC_SITE"],
		});
		expect(byName.api).toMatchObject({
			kind: "railpack",
			framework: { name: "Express" },
		});
		expect(byName.ui).toMatchObject({
			kind: "library",
			selected: false,
			note: "Library, used by web",
		});
		expect(byName.config?.note).toBe("Library, used by api");
		expect(units.at(-1)?.kind).toBe("library");
		expect(units.some((u) => u.path.startsWith("node_modules"))).toBe(false);
	});

	it("builds workspace apps from the root, filtered to the package", async () => {
		const { units } = await scan(turboMonorepo);
		const web = units.find((u) => u.name === "web");
		expect(web?.build).toMatchObject({
			buildType: "railpack",
			buildPath: "/",
			buildCommand: "pnpm turbo run build --filter=@acme/web",
			startCommand: "pnpm --filter @acme/web run start",
			watchPaths: ["apps/web/**", "packages/ui/**", "pnpm-lock.yaml"],
		});
	});

	it("follows libraries that libraries use when picking watch paths", async () => {
		const { units } = await scan(turboMonorepo);
		const api = units.find((u) => u.name === "api");
		expect(api?.build?.watchPaths).toEqual([
			"apps/api/**",
			"packages/db/**",
			"packages/config/**",
			"pnpm-lock.yaml",
		]);
	});

	it("offers the API's internal address to the web app", async () => {
		const { hints, units } = await scan(turboMonorepo);
		const web = units.find((u) => u.name === "web");
		expect(hints).toEqual([
			expect.objectContaining({
				unitId: web?.id,
				key: "API_URL",
				ref: "api",
				value: "http://{{api}}:3000",
			}),
		]);
	});
});

describe("findServices: other workspace tools", () => {
	it("hands Nx projects to Railpack by name", async () => {
		const { units, workspace } = await scan({
			"package.json": pkg({ name: "org", devDependencies: { nx: "20" } }),
			"package-lock.json": "",
			"nx.json": "{}",
			"apps/shop/project.json": pkg({
				name: "shop",
				projectType: "application",
			}),
			"apps/shop/next.config.js": "",
			"libs/cart/project.json": pkg({ name: "cart", projectType: "library" }),
		});
		expect(workspace).toMatchObject({ nx: true, packageManager: "npm" });
		expect(units.map((u) => [u.name, u.kind])).toEqual([
			["shop", "railpack"],
			["cart", "library"],
		]);
		expect(units[0]?.build).toMatchObject({
			nxProject: "shop",
			buildCommand: null,
			startCommand: null,
			watchPaths: ["apps/shop/**", "package-lock.json"],
		});
	});

	it("reads npm workspaces from package.json", async () => {
		const { units } = await scan({
			"package.json": pkg({ workspaces: ["services/*"] }),
			"package-lock.json": "",
			"services/worker/package.json": pkg({
				name: "worker",
				scripts: { start: "node index.js" },
				dependencies: { fastify: "5" },
			}),
		});
		expect(units[0]?.build).toMatchObject({
			buildCommand: null,
			startCommand: "npm run start --workspace=worker",
		});
	});

	it("uses Bun filters when the lockfile is Bun's", async () => {
		expect(
			workspaceCommands(
				{ packageManager: "bun", turbo: false, nx: false },
				"web",
				{ build: "vite build", start: "vite preview" },
			),
		).toEqual({
			build: "bun run --filter web build",
			start: "bun run --filter web start",
		});
	});
});

describe("findServices: Dockerfiles and Compose", () => {
	it("finds a Dockerfile in each service folder", async () => {
		const { units } = await scan({
			"README.md": "",
			"services/a/Dockerfile": "FROM node\nCOPY . .\nEXPOSE 4000\n",
			"services/a/package.json": pkg({ dependencies: { hono: "4" } }),
			"services/b/Dockerfile": "FROM golang\nCOPY go.mod ./\nEXPOSE 8080\n",
			"services/b/go.mod": "module b",
		});
		expect(units.map((u) => [u.name, u.kind, u.port])).toEqual([
			["a", "dockerfile", 4000],
			["b", "dockerfile", 8080],
		]);
		expect(units[0]?.build).toMatchObject({
			buildType: "dockerfile",
			buildPath: "/",
			dockerfile: "services/a/Dockerfile",
			dockerContextPath: "services/a",
			watchPaths: ["services/a/**"],
		});
		expect(units[1]?.framework?.name).toBe("Go");
	});

	it("builds from the root when the Dockerfile copies root files", async () => {
		const { units } = await scan({
			"pnpm-lock.yaml": "",
			"package.json": pkg({ name: "root" }),
			"docker/api/Dockerfile":
				"FROM node\nCOPY package.json pnpm-lock.yaml ./\nCOPY --from=build /app /app\n",
		});
		expect(units[0]?.build?.dockerContextPath).toBe(".");
	});

	it("lists a root Compose file and a root Dockerfile, picking Compose for many services", async () => {
		const { units } = await scan({
			Dockerfile: "FROM node\nEXPOSE 3000\n",
			"docker-compose.yml":
				"services:\n  app:\n    build: .\n    ports:\n      - 3000:3000\n  db:\n    image: postgres\nvolumes:\n  data:\n",
			"package.json": pkg({ scripts: { start: "node ." } }),
		});
		expect(units.map((u) => [u.kind, u.name, u.selected])).toEqual([
			["compose", "acme", true],
			["dockerfile", "acme-2", false],
		]);
		expect(units[0]).toMatchObject({
			composeServices: 2,
			build: { composePath: "./docker-compose.yml", watchPaths: [] },
		});
	});

	it("unticks Dockerfiles that the Compose file already builds", async () => {
		const { units } = await scan({
			"compose.yaml":
				"services:\n  a:\n    build:\n      context: ./services/a\n  b:\n    build: ./services/b\n",
			"services/a/Dockerfile": "FROM node\n",
			"services/b/Dockerfile": "FROM node\n",
		});
		const a = units.find((u) => u.name === "a");
		expect(a).toMatchObject({ selected: false, note: "Built by compose.yaml" });
	});

	it("keeps a single-folder repository as one root app", async () => {
		const { units, workspace } = await scan({
			"package.json": pkg({
				scripts: { start: "node ." },
				dependencies: { express: "4" },
			}),
			"src/index.js": "",
		});
		expect(workspace).toBeNull();
		expect(units).toHaveLength(1);
		expect(units[0]).toMatchObject({
			path: "",
			kind: "railpack",
			build: { buildPath: "/", watchPaths: [] },
		});
	});

	it("gives a standalone app in a subfolder its own build path", async () => {
		const { units } = await scan({
			"README.md": "",
			"backend/requirements.txt": "fastapi\nuvicorn\n",
			"frontend/package.json": pkg({
				scripts: { build: "vite build" },
				devDependencies: { vite: "6" },
			}),
			"frontend/examples/demo/package.json": pkg({ scripts: { start: "x" } }),
		});
		expect(
			units.map((u) => [u.name, u.build?.buildPath, u.framework?.name]),
		).toEqual([
			["backend", "/backend", "FastAPI"],
			["frontend", "/frontend", "Vite"],
		]);
	});

	it("ignores folders deeper than four levels", async () => {
		const { units } = await scan({
			"a/b/c/d/e/Dockerfile": "FROM node\n",
			"a/b/c/d/Dockerfile": "FROM node\n",
		});
		expect(units.map((u) => u.path)).toEqual(["a/b/c/d"]);
	});
});

describe("small parsers", () => {
	it("reads pnpm workspace globs", () => {
		expect(
			pnpmWorkspacePatterns(
				"packages:\n  - 'apps/*' # apps\n  - packages/**\n  - '!**/test/**'\ncatalog:\n  react: 19\n",
			),
		).toEqual(["apps/*", "packages/**", "!**/test/**"]);
	});

	it("counts Compose services", () => {
		expect(
			composeServiceCount(
				"version: '3'\nservices:\n  web:\n    image: x\n    environment:\n      A: 1\n  worker:\n    image: y\n",
			),
		).toBe(2);
	});

	it("lists COPY sources, skipping other stages", () => {
		expect(
			dockerfileSources(
				"COPY --chown=node package.json ./\nCOPY --from=deps /a /b\nADD a b c/\n",
			),
		).toEqual(["package.json", "a", "b"]);
	});

	it("leaves the root unwatched so any change redeploys", () => {
		expect(watchPathsFor("", ["packages/ui"], ["pnpm-lock.yaml"])).toEqual([]);
	});

	it("fills service references and skips Dokploy's own syntax", () => {
		expect(
			resolveServiceRefs(
				"API_URL=http://{{api}}:3000\nA=${{project.B}}\nC={{nope}}",
				{
					api: "acme-api-x1y2z3",
				},
			),
		).toBe("API_URL=http://acme-api-x1y2z3:3000\nA=${{project.B}}\nC={{nope}}");
	});

	it("adds Railpack commands unless the variables already set them", () => {
		expect(
			railpackEnvLines(
				{
					buildCommand: "pnpm --filter web... run build",
					startCommand: "pnpm --filter web run start",
					nxProject: null,
				},
				"RAILPACK_START_CMD=node server.js",
			),
		).toEqual(["RAILPACK_BUILD_CMD=pnpm --filter web... run build"]);
	});
});

describe("scanRepository", () => {
	const provider = {
		githubId: "gh-1",
		githubAppId: 1,
		githubPrivateKey: "key",
		githubInstallationId: "100",
		githubUrl: "https://github.com",
		githubAppName: null,
	};

	beforeEach(() => {
		forgetScanCache();
		gh.calls = { getTree: 0, getBlob: 0 };
		gh.blobs = {
			s1: pkg({
				name: "web",
				scripts: { start: "next start" },
				dependencies: { next: "15" },
			}),
			s2: "packages:\n  - apps/*\n",
			s3: "FROM node\nEXPOSE 8080\n",
		};
	});

	it("reads the tree once and caches it for a few minutes", async () => {
		gh.trees = {
			"main:r": {
				truncated: false,
				tree: [
					{ path: "pnpm-workspace.yaml", type: "blob", sha: "s2" },
					{ path: "apps", type: "tree", sha: "t1" },
					{ path: "apps/web/package.json", type: "blob", sha: "s1" },
				],
			},
		};
		const first = await scanRepository(provider, "acme", "shop", "main");
		await scanRepository(provider, "acme", "shop", "main");
		expect(first.units.map((u) => u.name)).toEqual(["web"]);
		expect(first.truncated).toBe(false);
		expect(gh.calls.getTree).toBe(1);
	});

	it("reads each top folder on its own when GitHub truncates the tree", async () => {
		gh.trees = {
			"main:r": { truncated: true, tree: [] },
			main: {
				truncated: false,
				tree: [
					{ path: "api", type: "tree", sha: "t-api" },
					{ path: "node_modules", type: "tree", sha: "t-nm" },
					{ path: "README.md", type: "blob", sha: "s0" },
				],
			},
			"t-api:r": {
				truncated: false,
				tree: [{ path: "Dockerfile", type: "blob", sha: "s3" }],
			},
		};
		const result = await scanRepository(provider, "acme", "big", "main");
		expect(result.truncated).toBe(false);
		expect(result.units).toEqual([
			expect.objectContaining({ name: "api", kind: "dockerfile", port: 8080 }),
		]);
		expect(result.fileCount).toBe(2);
	});

	it("says so when a folder is still too big", async () => {
		gh.trees = {
			"main:r": { truncated: true, tree: [] },
			main: {
				truncated: false,
				tree: [{ path: "web", type: "tree", sha: "t-web" }],
			},
			"t-web:r": { truncated: true, tree: [] },
		};
		const result = await scanRepository(provider, "acme", "huge", "main");
		expect(result.truncated).toBe(true);
	});

	it("skips files too big to read", async () => {
		gh.trees = {
			"main:r": {
				truncated: false,
				tree: [
					{ path: "Dockerfile", type: "blob", sha: "s3", size: 2_000_000 },
				],
			},
		};
		const result = await scanRepository(provider, "acme", "fat", "main");
		expect(result.units[0]?.port).toBeNull();
		expect(gh.calls.getBlob).toBe(0);
	});
});
