import type { FileConfig } from "@dokploy/server/utils/traefik/file-types";
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as string[]);
const store = vi.hoisted(() => ({
	row: null as Record<string, unknown> | null,
	config: null as unknown,
	nextExists: true,
}));

vi.mock("@dokploy/server/db", () => {
	const update = () => {
		const chain = {
			set: (values: Record<string, unknown>) => {
				store.row = { ...store.row, ...values };
				return chain;
			},
			where: () => chain,
			returning: async () => [store.row],
		};
		return chain;
	};
	return {
		db: {
			update,
			query: {
				abhashBlueGreen: { findFirst: async () => store.row },
				abhashTraefikMiddleware: { findMany: async () => [] },
			},
		},
	};
});

vi.mock("@dokploy/server/utils/builders", async (importOriginal) => ({
	...(await importOriginal<object>()),
	mechanizeDockerContainer: vi.fn(async () => {
		calls.push("update-live");
	}),
}));

vi.mock("@dokploy/server/utils/servers/remote-docker", () => ({
	getRemoteDocker: async () => ({
		getService: () => ({
			inspect: async () => {
				if (!store.nextExists) throw new Error("no such service");
				return {};
			},
			remove: async () => {
				calls.push("remove-next");
				store.nextExists = false;
			},
		}),
	}),
}));

vi.mock(
	"@dokploy/server/utils/traefik/application",
	async (importOriginal) => ({
		...(await importOriginal<object>()),
		loadOrCreateConfig: () => structuredClone(store.config),
		writeAppTraefikConfig: async (config: FileConfig) => {
			const target = Object.values(config.http?.services ?? {})
				.map((s) => ("loadBalancer" in s ? s.loadBalancer?.servers[0].url : ""))
				.join(",");
			calls.push(`write:${target}`);
			store.config = config;
		},
	}),
);

const appName = "shop-web";

const liveConfig = (host: string): FileConfig => ({
	http: {
		routers: {
			[`${appName}-router-1`]: {
				rule: "Host(`shop.example.com`)",
				service: `${appName}-service-1`,
				entryPoints: ["web"],
			},
		},
		services: {
			[`${appName}-service-1`]: {
				loadBalancer: {
					servers: [{ url: `http://${host}:3000` }],
					passHostHeader: true,
				},
			},
		},
	},
});

const app = {
	applicationId: "app-1",
	appName,
	serverId: null,
	domains: [],
} as unknown as Parameters<
	typeof import("@dokploy/server/services/abhash/blue-green")["finishBlueGreen"]
>[0];

const row = (phase: string) => ({
	applicationId: "app-1",
	phase,
	active: "next",
	askBeforeSwitch: false,
	keepMinutes: 10,
	events: [],
});

describe("blue-green actions", () => {
	beforeEach(() => {
		calls.length = 0;
		store.nextExists = true;
		store.config = liveConfig(`${appName}-next`);
	});

	it("finishes in order: update the live copy, move traffic, then remove the next copy", async () => {
		const { finishBlueGreen } = await import(
			"@dokploy/server/services/abhash/blue-green"
		);
		store.row = row("switched");
		await finishBlueGreen(app);
		expect(calls).toEqual([
			"update-live",
			`write:http://${appName}:3000`,
			"remove-next",
		]);
		expect(store.row).toMatchObject({ phase: "finished", active: "live" });
	});

	it("keeps traffic on the next copy when the live copy can't take the new version", async () => {
		const builders = await import("@dokploy/server/utils/builders");
		vi.mocked(builders.mechanizeDockerContainer).mockRejectedValueOnce(
			new Error("rolled back"),
		);
		const { finishBlueGreen } = await import(
			"@dokploy/server/services/abhash/blue-green"
		);
		store.row = row("switched");
		await finishBlueGreen(app);
		expect(calls).toEqual([]);
		expect(store.row).toMatchObject({ phase: "switched", active: "next" });
		expect(String(store.row?.message)).toContain("rolled back");
	});

	it("switches back by moving traffic first, then removing the next copy", async () => {
		const { switchBack } = await import(
			"@dokploy/server/services/abhash/blue-green"
		);
		store.row = row("switched");
		await switchBack(app);
		expect(calls).toEqual([`write:http://${appName}:3000`, "remove-next"]);
		expect(store.row).toMatchObject({ phase: "switched_back", active: "live" });
	});
});
