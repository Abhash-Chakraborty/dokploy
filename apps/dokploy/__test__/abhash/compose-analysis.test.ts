import {
	analyzeCompose,
	findInterpolations,
	interpolate,
	missingEnv,
} from "@dokploy/server/services/abhash/compose/analysis";
import { describe, expect, it } from "vitest";

const stack = `
services:
  web:
    build:
      context: ./web
      dockerfile: Dockerfile.prod
    ports:
      - "3000:3000"
    environment:
      API_URL: http://api:8000
      NEXT_PUBLIC_SITE_NAME: \${SITE_NAME:-Notes}
    depends_on:
      - api
  api:
    image: ghcr.io/example/notes-api:1.4
    expose:
      - "8000"
    environment:
      - DATABASE_URL=postgres://notes:\${POSTGRES_PASSWORD:?set a password}@db:5432/notes
      - REDIS_URL=redis://cache:6379
      - SECRET_KEY
    depends_on:
      db:
        condition: service_healthy
      cache:
        condition: service_started
  db:
    image: postgres:16-alpine
    environment:
      POSTGRES_USER: notes
      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD}
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U $$POSTGRES_USER"]
    volumes:
      - pgdata:/var/lib/postgresql/data
    ports:
      - "5432:5432"
  cache:
    image: redis:7
volumes:
  pgdata:
`;

describe("analyzeCompose: web, api, postgres and redis", () => {
	const result = analyzeCompose(stack);
	const byName = Object.fromEntries(result.services.map((s) => [s.name, s]));

	it("lists every service with image or build", () => {
		expect(result.error).toBeNull();
		expect(result.services.map((s) => s.name)).toEqual([
			"web",
			"api",
			"db",
			"cache",
		]);
		expect(byName.web?.build).toEqual({
			context: "./web",
			dockerfile: "Dockerfile.prod",
		});
		expect(byName.api?.image).toBe("ghcr.io/example/notes-api:1.4");
		expect(byName.api?.dependsOn).toEqual(["db", "cache"]);
		expect(byName.db?.volumes).toEqual([
			{
				type: "volume",
				source: "pgdata",
				target: "/var/lib/postgresql/data",
				readOnly: false,
			},
		]);
	});

	it("suggests domains for HTTP services only", () => {
		expect(result.suggestedDomains).toEqual([
			{ service: "web", port: 3000 },
			{ service: "api", port: 8000 },
		]);
		expect(byName.db?.httpGuess).toBeNull();
		expect(byName.cache?.httpGuess).toBeNull();
	});

	it("collects env references with defaults and required flags", () => {
		const env = Object.fromEntries(result.env.map((v) => [v.key, v]));
		expect(env.SITE_NAME).toMatchObject({
			required: false,
			default: "Notes",
			from: "${}",
			services: ["web"],
		});
		expect(env.POSTGRES_PASSWORD).toMatchObject({
			required: true,
			services: ["api", "db"],
		});
		expect(env.SECRET_KEY?.required).toBe(true);
		expect(env.POSTGRES_USER).toBeUndefined();
	});

	it("warns about host ports and reports the rest as missing env", () => {
		expect(
			result.warnings
				.filter((w) => w.kind === "host-port")
				.map((w) => w.service),
		).toEqual(["web", "db"]);
		expect(
			missingEnv(result, "POSTGRES_PASSWORD=x\nAPP_NAME=y").map((v) => v.key),
		).toEqual(["SITE_NAME", "SECRET_KEY"]);
	});
});

describe("interpolation", () => {
	it("handles every form and skips $$", () => {
		expect(
			findInterpolations(
				"$A ${B} ${C:-c} ${D-d} ${E:?err} ${F?err} ${G:+alt} $$H ${I:-${J}}",
			),
		).toEqual([
			{ name: "A", required: true },
			{ name: "B", required: true },
			{ name: "C", required: false, default: "c" },
			{ name: "D", required: false, default: "d" },
			{ name: "E", required: true },
			{ name: "F", required: true },
			{ name: "G", required: false },
			{ name: "I", required: false, default: "${J}" },
			{ name: "J", required: false },
		]);
	});

	it("resolves defaults and escapes", () => {
		expect(interpolate("${PORT:-8080}:80 $$HOME")).toBe("8080:80 $HOME");
		expect(interpolate("${PORT:-8080}", { PORT: "9000" })).toBe("9000");
		expect(interpolate("${X:+on}", { X: "1" })).toBe("on");
		expect(interpolate("${X:-${Y:-z}}")).toBe("z");
	});

	it("reads ports written with interpolation", () => {
		const result = analyzeCompose(`
services:
  app:
    image: node:22
    ports:
      - "\${APP_PORT:-4000}:4000"
`);
		expect(result.services[0]?.ports).toEqual([
			{ host: 4000, container: 4000, protocol: "tcp" },
		]);
		expect(result.env[0]).toMatchObject({ key: "APP_PORT", default: "4000" });
	});
});

describe("env_file and .env.example", () => {
	const file = `
services:
  app:
    image: ghcr.io/example/shop:latest
    env_file:
      - .env
      - path: ./config/optional.env
        required: false
      - ./config/app.env
    environment:
      PORT: \${PORT:-5000}
`;
	const example = `
# copy to .env
PORT=5000
STRIPE_KEY=
export MAIL_FROM="shop@example.com"
`;

	it("marks example keys as coming from env_file", () => {
		const result = analyzeCompose(file, {
			envExample: example,
			files: ["docker-compose.yml"],
		});
		const env = Object.fromEntries(result.env.map((v) => [v.key, v]));
		expect(env.PORT).toMatchObject({ from: "${}", default: "5000" });
		expect(env.STRIPE_KEY).toMatchObject({
			from: "env_file",
			required: true,
			services: ["app"],
		});
		expect(env.MAIL_FROM).toMatchObject({
			from: "env_file",
			required: false,
			default: "shop@example.com",
		});
		expect(result.services[0]?.envFile).toEqual([
			".env",
			"./config/optional.env",
			"./config/app.env",
		]);
		expect(result.services[0]?.httpGuess).toEqual({
			port: 5000,
			reason: "PORT is set to 5000",
		});
	});

	it("warns only about required env files that are missing", () => {
		const result = analyzeCompose(file, { files: ["docker-compose.yml"] });
		const missing = result.warnings.filter(
			(w) => w.kind === "env-file-missing",
		);
		expect(missing).toHaveLength(1);
		expect(missing[0]?.message).toContain("./config/app.env");
		expect(
			analyzeCompose(file, { files: ["config/app.env"] }).warnings,
		).toHaveLength(0);
	});

	it("lists example keys as plain .env.example when nothing reads .env", () => {
		const result = analyzeCompose("services:\n  app:\n    image: nginx\n", {
			envExample: "TOKEN=\n",
		});
		expect(result.env).toEqual([
			{ key: "TOKEN", required: false, from: ".env.example", services: [] },
		]);
	});
});

describe("warnings", () => {
	const file = `
services:
  proxy:
    image: nginx:1.27
    container_name: notes-proxy
    ports:
      - "80:80"
      - "127.0.0.1:8443:443"
    volumes:
      - ./nginx.conf:/etc/nginx/nginx.conf:ro
      - ./uploads:/srv/uploads
      - ../files/cache:/var/cache/nginx
      - /var/run/docker.sock:/var/run/docker.sock
  agent:
    image: ghcr.io/example/agent
    privileged: true
    network_mode: host
  tool:
    build: ../../shared/tool
`;
	const result = analyzeCompose(file, {
		composePath: "deploy/docker-compose.yml",
	});
	const kinds = result.warnings.map((w) => `${w.service}:${w.kind}`);

	it("flags host ports, container names, risky mounts and host networking", () => {
		expect(kinds).toEqual([
			"proxy:host-port",
			"proxy:host-port",
			"proxy:container-name",
			"proxy:bind-mount",
			"proxy:bind-mount",
			"agent:privileged",
			"agent:network-mode-host",
			"tool:build-context-outside",
		]);
		expect(result.warnings[0]?.message).toContain("Traefik already uses");
		expect(result.warnings[3]?.message).toContain("./uploads");
		expect(result.warnings[4]?.message).toContain("Docker socket");
	});

	it("keeps host-networked services out of domain suggestions", () => {
		expect(result.suggestedDomains).toEqual([{ service: "proxy", port: 80 }]);
	});

	it("allows a build context one folder up when the file is in a subfolder", () => {
		const ok = analyzeCompose("services:\n  a:\n    build: ..\n", {
			composePath: "deploy/docker-compose.yml",
		});
		expect(ok.warnings).toEqual([]);
	});
});

describe("profiles, build-only services, include and extends", () => {
	const file = `
include:
  - ./monitoring/compose.yaml
  - path: [./a.yaml, ./b.yaml]
x-common: &common
  restart: unless-stopped
services:
  site:
    <<: *common
    build: .
    expose: ["8080"]
  worker:
    build: .
    command: node worker.js
  docs:
    image: nginx
    profiles: [docs]
  admin:
    extends:
      file: common.yaml
      service: base
    image: adminer
`;
	const result = analyzeCompose(file);
	const byName = Object.fromEntries(result.services.map((s) => [s.name, s]));

	it("reads build-only services and merge keys", () => {
		expect(byName.site?.build).toEqual({
			context: ".",
			dockerfile: "Dockerfile",
		});
		expect(byName.site?.httpGuess?.port).toBe(8080);
		expect(byName.worker?.httpGuess).toBeNull();
		expect(byName.worker?.image).toBeUndefined();
	});

	it("keeps profiled services out of suggestions", () => {
		expect(byName.docs?.profiles).toEqual(["docs"]);
		expect(byName.docs?.httpGuess?.port).toBe(80);
		expect(result.suggestedDomains.map((d) => d.service)).toEqual([
			"site",
			"admin",
		]);
	});

	it("lists include and extends without resolving them", () => {
		expect(result.include).toEqual([
			"./monitoring/compose.yaml",
			"./a.yaml",
			"./b.yaml",
		]);
		expect(byName.admin?.extends).toEqual({
			service: "base",
			file: "common.yaml",
		});
		expect(byName.admin?.httpGuess).toEqual({
			port: 8080,
			reason: "adminer listens on 8080",
		});
	});

	it("reports a parse error instead of throwing", () => {
		const bad = analyzeCompose("services:\n  a: [\n");
		expect(bad.error).toBeTruthy();
		expect(bad.services).toEqual([]);
	});
});

describe("missingEnv with KEY: value lines", () => {
	it("counts a variable written with a colon as set, as dotenv does", () => {
		const analysis = analyzeCompose(
			"services:\n  proxy:\n    image: proxy\n    environment:\n      TOKEN: ${TOKEN}\n      DOMAIN: ${DOMAIN}\n",
		);
		expect(missingEnv(analysis, "TOKEN: abc123\n").map((v) => v.key)).toEqual([
			"DOMAIN",
		]);
	});

	it("still treats a URL-like key-less line as nothing", () => {
		const analysis = analyzeCompose(
			"services:\n  web:\n    image: web\n    environment:\n      URL: ${URL}\n",
		);
		expect(
			missingEnv(analysis, "https://example.test\n").map((v) => v.key),
		).toEqual(["URL"]);
	});
});
