import { applicationFromContainer } from "@dokploy/server/services/abhash/adopt/application";
import {
	adoptComposeFile,
	composeFromContainers,
} from "@dokploy/server/services/abhash/adopt/compose";
import {
	type DockerInspect,
	groupUnmanaged,
	managedReason,
	parseInspect,
} from "@dokploy/server/services/abhash/adopt/inspect";
import {
	removeCommand,
	runSwitchOver,
} from "@dokploy/server/services/abhash/adopt/switch";
import { describe, expect, it, vi } from "vitest";
import { parse } from "yaml";

const hex = (seed: string) => seed.repeat(64).slice(0, 64);

const inspect = (
	name: string,
	overrides: Partial<DockerInspect> & {
		labels?: Record<string, string>;
		running?: boolean;
	} = {},
): DockerInspect => ({
	Id: hex(name.charCodeAt(0).toString(16).slice(-1)),
	Name: `/${name}`,
	Image: `sha256:${hex("a")}`,
	Config: {
		Image: "nginx:1.27",
		Env: ["PATH=/usr/bin", "NGINX_VERSION=1.27"],
		Cmd: ["nginx", "-g", "daemon off;"],
		Entrypoint: ["/docker-entrypoint.sh"],
		Labels: overrides.labels ?? {},
		...overrides.Config,
	},
	State: {
		Status: overrides.running === false ? "exited" : "running",
		Running: overrides.running !== false,
	},
	HostConfig: overrides.HostConfig ?? {
		RestartPolicy: { Name: "unless-stopped" },
	},
	Mounts: overrides.Mounts ?? [],
	NetworkSettings: overrides.NetworkSettings ?? {
		Networks: { bridge: {} },
	},
});

describe("which containers Dokploy already manages", () => {
	const appNames = new Set(["web-abc123", "stack-x1y2z3"]);

	it.each([
		[
			"a swarm task",
			{ labels: { "com.docker.swarm.service.name": "web-abc123" } },
			"anything",
			"swarm",
		],
		[
			"a sandbox container",
			{ labels: { "com.abhash.sandbox": "1" } },
			"pg",
			"sandbox",
		],
		["Dokploy's Traefik", {}, "dokploy-traefik", "dokploy"],
		["Dokploy's Postgres", {}, "dokploy-postgres", "dokploy"],
		[
			"a Dokploy compose service",
			{ labels: { "com.docker.compose.project": "stack-x1y2z3" } },
			"stack-x1y2z3-app-1",
			"service",
		],
		[
			"a container labelled by Dokploy",
			{ labels: { "dokploy.application.id": "abc" } },
			"anything",
			"dokploy",
		],
	] as const)("%s is managed", (_label, extra, name, reason) => {
		const container = parseInspect(
			inspect(name, {
				labels: { ...(extra as { labels?: Record<string, string> }).labels },
			}),
		);
		expect(managedReason(container, appNames)).toBe(reason);
	});

	it("leaves hand-started containers and projects unmanaged", () => {
		const containers = [
			inspect("dokploy", {}),
			inspect("gitea", {
				labels: {
					"com.docker.compose.project": "gitea",
					"com.docker.compose.service": "server",
					"com.docker.compose.project.config_files": "/srv/gitea/compose.yml",
					"com.docker.compose.project.working_dir": "/srv/gitea",
				},
			}),
			inspect("1-redis", { running: false }),
			inspect("2-swarm", {
				labels: { "com.docker.swarm.service.name": "web-abc123" },
			}),
		].map(parseInspect);
		const list = groupUnmanaged(containers, appNames);
		expect(list.projects).toHaveLength(1);
		expect(list.projects[0]).toMatchObject({
			project: "gitea",
			configFiles: ["/srv/gitea/compose.yml"],
			workingDir: "/srv/gitea",
			running: 1,
		});
		expect(list.containers.map((c) => c.name)).toEqual(["1-redis"]);
		expect(list.stats).toMatchObject({
			projects: 1,
			containers: 1,
			running: 1,
			total: 2,
			managed: 2,
		});
	});

	it("never returns env values, only a count", () => {
		const list = groupUnmanaged(
			[
				parseInspect(
					inspect("app", {
						Config: { Env: ["SECRET=hunter2", "PATH=/bin"] },
					}),
				),
			],
			new Set(),
		);
		expect(JSON.stringify(list)).not.toContain("hunter2");
		expect(list.containers[0]?.envCount).toBe(2);
	});
});

describe("compose volume rewriting", () => {
	const source = `
version: "3.8"
name: blog
services:
  db:
    image: postgres:16
    container_name: blog-db
    volumes:
      - pgdata:/var/lib/postgresql/data
      - ./init:/docker-entrypoint-initdb.d:ro
    env_file: .env.db
  web:
    build: ./web
    volumes:
      - type: bind
        source: ../shared
        target: /shared
      - uploads:/uploads
      - cache:/cache
volumes:
  pgdata: {}
  uploads:
    name: blog-uploads
  cache: {}
  old:
    external: true
`;

	const result = adoptComposeFile(source, {
		project: "blog",
		workingDir: "/srv/blog",
		labelledVolumes: new Map([["pgdata", "blog_pgdata"]]),
		existingVolumes: new Set(["blog_pgdata", "blog-uploads"]),
	});
	const doc = parse(result.content);

	it("makes existing named volumes external under their real names", () => {
		expect(doc.volumes.pgdata).toEqual({ external: true, name: "blog_pgdata" });
		expect(doc.volumes.uploads).toEqual({
			external: true,
			name: "blog-uploads",
		});
		expect(doc.volumes.old).toEqual({ external: true });
		expect(result.reusedVolumes).toEqual([
			{ key: "pgdata", name: "blog_pgdata" },
			{ key: "uploads", name: "blog-uploads" },
		]);
	});

	it("leaves a volume that was never created alone and says so", () => {
		expect(doc.volumes.cache).toEqual({});
		expect(result.notes.some((note) => note.includes("cache"))).toBe(true);
	});

	it("resolves relative paths against the original working directory", () => {
		expect(doc.services.db.volumes).toContain(
			"/srv/blog/init:/docker-entrypoint-initdb.d:ro",
		);
		expect(doc.services.db.env_file).toBe("/srv/blog/.env.db");
		expect(doc.services.web.build).toBe("/srv/blog/web");
		expect(doc.services.web.volumes[0].source).toBe("/srv/shared");
	});

	it("drops container_name, version and the project name", () => {
		expect(doc.services.db.container_name).toBeUndefined();
		expect(doc.version).toBeUndefined();
		expect(doc.name).toBeUndefined();
	});

	it("rebuilds a missing compose file from the containers, env kept out of it", () => {
		const container = parseInspect(
			inspect("blog-db-1", {
				labels: {
					"com.docker.compose.project": "blog",
					"com.docker.compose.service": "db",
				},
				Config: { Env: ["PATH=/usr/bin", "POSTGRES_PASSWORD=s3cret"] },
				Mounts: [
					{
						Type: "volume",
						Name: "blog_pgdata",
						Source: "/var/lib/docker/volumes/blog_pgdata/_data",
						Destination: "/var/lib/postgresql/data",
						RW: true,
					},
				],
			}),
		);
		const generated = composeFromContainers(
			"blog",
			[container],
			new Map([[container.imageId, ["PATH=/usr/bin"]]]),
		);
		expect(generated.content).not.toContain("s3cret");
		expect(generated.env).toBe("POSTGRES_PASSWORD=s3cret");
		const rebuilt = parse(generated.content);
		expect(rebuilt.services.db.environment).toEqual({
			POSTGRES_PASSWORD: "${POSTGRES_PASSWORD}",
		});
		const adopted = parse(
			adoptComposeFile(generated.content, {
				project: "blog",
				workingDir: null,
				labelledVolumes: new Map(),
				existingVolumes: new Set(["blog_pgdata"]),
			}).content,
		);
		expect(adopted.volumes.pgdata).toEqual({
			external: true,
			name: "blog_pgdata",
		});
		expect(adopted.services.db.volumes).toEqual([
			"pgdata:/var/lib/postgresql/data",
		]);
	});
});

describe("container inspect to application", () => {
	const container = parseInspect(
		inspect("ghost", {
			Config: {
				Image: "ghost:5",
				Env: ["PATH=/usr/bin", "NODE_ENV=production", "url=https://blog.test"],
				Cmd: ["node", "current/index.js"],
				Entrypoint: ["docker-entrypoint.sh"],
			},
			HostConfig: {
				RestartPolicy: { Name: "on-failure", MaximumRetryCount: 3 },
				PortBindings: {
					"2368/tcp": [
						{ HostIp: "0.0.0.0", HostPort: "8080" },
						{ HostIp: "::", HostPort: "8080" },
					],
					"9000/tcp": [{ HostIp: "127.0.0.1", HostPort: "9000" }],
				},
			},
			Mounts: [
				{
					Type: "volume",
					Name: "ghost-content",
					Source: "/var/lib/docker/volumes/ghost-content/_data",
					Destination: "/var/lib/ghost/content",
					RW: true,
				},
				{
					Type: "bind",
					Source: "/srv/ghost/config.json",
					Destination: "/var/lib/ghost/config.production.json",
					RW: false,
				},
			],
			NetworkSettings: { Networks: { bridge: {}, proxy: {} } },
		}),
	);
	const image = {
		env: ["PATH=/usr/bin", "NODE_ENV=production"],
		cmd: ["node", "current/index.js"],
		entrypoint: ["docker-entrypoint.sh"],
		pullable: true,
	};

	it("keeps only the env the container added to its image", () => {
		const plan = applicationFromContainer(container, image);
		expect(plan.env).toBe("url=https://blog.test");
		expect(plan.envCount).toBe(1);
	});

	it("publishes wildcard ports once and skips ones bound to one address", () => {
		const plan = applicationFromContainer(container, image);
		expect(plan.ports).toEqual([
			{
				publishedPort: 8080,
				targetPort: 2368,
				protocol: "tcp",
				publishMode: "host",
			},
		]);
		expect(plan.notes.some((note) => note.includes("127.0.0.1:9000"))).toBe(
			true,
		);
	});

	it("mounts the same named volume and the same host path", () => {
		const plan = applicationFromContainer(container, image);
		expect(plan.mounts).toEqual([
			{
				type: "volume",
				volumeName: "ghost-content",
				mountPath: "/var/lib/ghost/content",
			},
			{
				type: "bind",
				hostPath: "/srv/ghost/config.json",
				mountPath: "/var/lib/ghost/config.production.json",
			},
		]);
	});

	it("maps the restart policy and leaves the image's own command alone", () => {
		const plan = applicationFromContainer(container, image);
		expect(plan.restartPolicySwarm).toEqual({
			Condition: "on-failure",
			MaxAttempts: 3,
		});
		expect(plan.command).toBeNull();
		expect(plan.args).toBeNull();
	});

	it("carries an overridden command and entrypoint", () => {
		const plan = applicationFromContainer(container, {
			...image,
			cmd: ["npm", "start"],
			entrypoint: null,
		});
		expect(plan.command).toBe("docker-entrypoint.sh");
		expect(plan.args).toEqual(["node", "current/index.js"]);
	});
});

describe("switch over", () => {
	const containers = [
		{ id: hex("1"), restart: "always" },
		{ id: hex("2"), restart: "no" },
	];

	it("stops the originals, then deploys", async () => {
		const calls: string[] = [];
		const run = vi.fn(async (command: string) => {
			calls.push(command);
			return { stdout: "", stderr: "" };
		});
		const deploy = vi.fn(async () => {
			calls.push("deploy");
		});
		const result = await runSwitchOver({ run, containers, deploy });
		expect(result.ok).toBe(true);
		expect(calls).toHaveLength(2);
		expect(calls[0]).toContain("docker update --restart=no");
		expect(calls[0]).toContain("docker stop");
		expect(calls[0]).not.toContain("docker rm");
		expect(calls[1]).toBe("deploy");
	});

	it("starts the originals again with their restart policy when the deploy fails", async () => {
		const calls: string[] = [];
		const run = vi.fn(async (command: string) => {
			calls.push(command);
			return { stdout: "", stderr: "" };
		});
		const result = await runSwitchOver({
			run,
			containers,
			deploy: async () => {
				throw new Error("pull access denied");
			},
		});
		expect(result).toMatchObject({
			ok: false,
			restored: true,
			error: "pull access denied",
		});
		expect(calls).toHaveLength(2);
		expect(calls[1]).toContain(`docker update --restart=always ${hex("1")}`);
		expect(calls[1]).not.toContain(`--restart=no ${hex("2")}`);
		expect(calls[1]).toContain(`docker start ${hex("1")} ${hex("2")}`);
	});

	it("reports when the originals could not be started again", async () => {
		let call = 0;
		const run = vi.fn(async () => {
			call += 1;
			if (call === 2) throw new Error("daemon gone");
			return { stdout: "", stderr: "" };
		});
		const result = await runSwitchOver({
			run,
			containers,
			deploy: async () => {
				throw new Error("boom");
			},
		});
		expect(result).toMatchObject({
			ok: false,
			restored: false,
			restoreError: "daemon gone",
		});
	});

	it("refuses anything that is not a container id", async () => {
		await expect(
			runSwitchOver({
				run: vi.fn(),
				containers: [{ id: "x; rm -rf /", restart: "no" }],
				deploy: vi.fn(),
			}),
		).rejects.toThrow("Not a container id");
	});

	it("removes exactly the given containers, without their volumes", () => {
		expect(removeCommand([hex("1"), hex("2")])).toBe(
			`docker rm ${hex("1")} ${hex("2")}`,
		);
	});
});
