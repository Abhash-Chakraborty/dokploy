import {
	detectFramework,
	detectFromFiles,
	envExampleKeys,
	exposedPort,
} from "@dokploy/server/services/abhash/github/hub";
import { describe, expect, it } from "vitest";

describe("detectFromFiles", () => {
	it("prefers a Dockerfile", () => {
		expect(
			detectFromFiles(["Dockerfile", "docker-compose.yml", "package.json"]),
		).toMatchObject({ kind: "application", buildType: "dockerfile" });
	});

	it("runs a compose file as a stack, keeping its exact name", () => {
		expect(detectFromFiles(["Compose.yaml", "README.md"])).toMatchObject({
			kind: "compose",
			composePath: "./Compose.yaml",
		});
	});

	it("falls back to Railpack", () => {
		expect(detectFromFiles(["package.json", "src"])).toMatchObject({
			kind: "application",
			buildType: "railpack",
		});
	});

	it("handles an empty repository", () => {
		expect(detectFromFiles([]).buildType).toBe("railpack");
	});
});

describe("exposedPort", () => {
	it("reads the last EXPOSE, which belongs to the final stage", () => {
		expect(
			exposedPort(
				"FROM node AS build\nEXPOSE 5173\nFROM nginx\nexpose 8080/tcp 443\n",
			),
		).toBe(8080);
	});

	it("ignores variables and missing lines", () => {
		expect(exposedPort("FROM node\nEXPOSE ${PORT}\n")).toBeNull();
		expect(exposedPort("FROM node\n")).toBeNull();
	});
});

describe("envExampleKeys", () => {
	it("lists keys once, skipping comments, blanks and export", () => {
		expect(
			envExampleKeys(
				"# database\nDATABASE_URL=postgres://x\n\nexport PORT=3000\nPORT=4000\nnot a key\n",
			),
		).toEqual(["DATABASE_URL", "PORT"]);
	});
});

const pkg = (dependencies: Record<string, string>, dev = {}) =>
	JSON.stringify({ dependencies, devDependencies: dev });

describe("detectFramework", () => {
	it.each([
		[{ next: "15", react: "19" }, "Next.js"],
		[{ nuxt: "3" }, "Nuxt"],
		[{ "@remix-run/node": "2", express: "4" }, "Remix"],
		[{ astro: "5" }, "Astro"],
		[{ "@angular/core": "19", express: "4" }, "Angular"],
		[{ "@nestjs/core": "10", express: "4" }, "NestJS"],
		[{ hono: "4" }, "Hono"],
		[{ fastify: "5" }, "Fastify"],
		[{ express: "4", vite: "6" }, "Express"],
	])("reads %o from package.json", (deps, name) => {
		expect(detectFramework({ "package.json": pkg(deps) })?.name).toBe(name);
	});

	it("looks at devDependencies, so SvelteKit and Vite apps are found", () => {
		expect(
			detectFramework({
				"package.json": pkg({}, { "@sveltejs/kit": "2", vite: "6" }),
			}),
		).toEqual({ name: "SvelteKit", icon: "svelte" });
		expect(
			detectFramework({ "package.json": pkg({ react: "19" }, { vite: "6" }) })
				?.name,
		).toBe("Vite");
	});

	it("reads Python manifests by package name, not substrings", () => {
		expect(
			detectFramework({ "requirements.txt": "Django==5.1\npsycopg[binary]\n" })
				?.name,
		).toBe("Django");
		expect(
			detectFramework({
				"pyproject.toml":
					'[project]\ndependencies = ["fastapi[standard]>=0.115"]',
			})?.name,
		).toBe("FastAPI");
		expect(
			detectFramework({ "requirements.txt": "flask\ngunicorn\n" })?.name,
		).toBe("Flask");
		expect(
			detectFramework({ "requirements.txt": "django-environ\nflask-cors\n" }),
		).toBeNull();
	});

	it("knows Go, Rails, Laravel and plain static sites", () => {
		expect(detectFramework({ "go.mod": null })?.name).toBe("Go");
		expect(
			detectFramework({
				Gemfile: 'source "https://rubygems.org"\ngem "rails", "~> 8.0"',
			})?.name,
		).toBe("Rails");
		expect(
			detectFramework({
				"composer.json": JSON.stringify({
					require: { php: "^8.2", "laravel/framework": "^11" },
				}),
			})?.name,
		).toBe("Laravel");
		expect(detectFramework({ "index.html": null, "style.css": null })).toEqual({
			name: "Static site",
			icon: null,
		});
	});

	it("returns null for unknown or unreadable manifests", () => {
		expect(
			detectFramework({ "package.json": pkg({ lodash: "4" }) }),
		).toBeNull();
		expect(detectFramework({ "package.json": "{ not json" })).toBeNull();
		expect(
			detectFramework({ "package.json": null, "index.html": null }),
		).toBeNull();
		expect(detectFramework({})).toBeNull();
	});
});
