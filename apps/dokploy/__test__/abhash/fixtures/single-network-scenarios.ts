import type { RuleSource } from "@dokploy/server/db/schema";
import type {
	CompileContext,
	CompileState,
} from "@dokploy/server/services/abhash/firewall/compile";

/**
 * Servers in organizations with one secure network, or with the
 * multi-network switch off, as contextFor builds them. The firewall output
 * for each was recorded from v0.53.0 in single-network-v0.53.0.json and must
 * never change: the live servers are checked for drift against its hashes.
 */
export type Scenario = {
	name: string;
	context: CompileContext;
	state: Omit<CompileState, "userRules">;
	/** Rules you wrote, before their sources are resolved. */
	userRules: (Omit<CompileState["userRules"][number], "from"> & {
		source: RuleSource;
	})[];
};

const base = { serverId: "s1", organizationId: "o1", sshPort: 22 };

const userRules: Scenario["userRules"] = [
	{
		id: "r-any",
		chain: "input",
		action: "allow",
		protocol: "tcp",
		port: "8080",
		comment: "Public API",
		source: { kind: "any" },
	},
	{
		id: "r-cidr",
		chain: "input",
		action: "deny",
		protocol: "tcp",
		port: "22",
		comment: "",
		source: { kind: "cidr", value: "203.0.113.0/24" },
	},
	{
		id: "r-mesh",
		chain: "input",
		action: "allow",
		protocol: "tcp",
		port: "9100:9110",
		comment: "Exporters",
		source: { kind: "mesh" },
	},
	{
		id: "r-own-net",
		chain: "input",
		action: "limit",
		protocol: "tcp",
		port: "2222",
		comment: "Second SSH",
		source: { kind: "mesh", providerId: "net" },
	},
	{
		id: "r-other-net",
		chain: "input",
		action: "allow",
		protocol: "udp",
		port: "53",
		comment: "",
		source: { kind: "mesh", providerId: "gone" },
	},
	{
		id: "r-control",
		chain: "input",
		action: "allow",
		protocol: "tcp",
		port: "9000",
		comment: "From Dokploy",
		source: { kind: "control" },
	},
	{
		id: "r-docker-mesh",
		chain: "docker",
		action: "allow",
		protocol: "tcp",
		port: "6379",
		comment: "Redis",
		source: { kind: "mesh" },
	},
	{
		id: "r-docker-net",
		chain: "docker",
		action: "allow",
		protocol: "tcp",
		port: "27017",
		comment: "",
		source: { kind: "mesh", providerId: "net" },
	},
	{
		id: "r-docker-deny",
		chain: "docker",
		action: "reject",
		protocol: "udp",
		port: "5353",
		comment: "",
		source: { kind: "cidr", value: "2001:db8::/32" },
	},
];

const state: Scenario["state"] = {
	disabledAutoRules: ["web-tls"],
	openDatabases: ["public-db"],
	keptPorts: [
		{
			protocol: "tcp",
			port: 9000,
			chain: "input",
			scope: "mesh",
			process: "minio",
			keptAt: "2026-12-01T00:00:00.000Z",
		},
		{
			protocol: "tcp",
			port: 22,
			chain: "input",
			scope: "any",
			process: "sshd",
			keptAt: "2026-12-01T00:00:00.000Z",
		},
		{
			protocol: "tcp",
			port: 8443,
			chain: "docker",
			scope: "closed",
			process: "",
			keptAt: "2026-12-01T00:00:00.000Z",
		},
	] as CompileState["keptPorts"],
	swarmActive: true,
	serverType: "deploy",
	databases: [
		{ port: 5432, name: "shop-db" },
		{ port: 3306, name: "public-db" },
	],
	meshKinds: [],
};

export const SCENARIOS: Scenario[] = [
	{
		name: "tailscale, reached over the mesh",
		context: {
			...base,
			meshSubnet: "100.64.0.0/10",
			meshSubnets: ["100.64.0.0/10"],
			controlAddress: "100.64.0.0/10",
			networks: [
				{
					providerId: "net",
					name: "Tailscale",
					kind: "tailscale",
					range: "100.64.0.0/10",
				},
			],
			origins: [{ label: "Tailscale", address: "100.100.1.1" }],
		} as CompileContext,
		state: { ...state, meshKinds: ["tailscale"] },
		userRules,
	},
	{
		name: "netbird, reached over the public address",
		context: {
			...base,
			sshPort: 2202,
			meshSubnet: "10.88.0.0/16",
			meshSubnets: ["10.88.0.0/16"],
			controlAddress: null,
			networks: [
				{
					providerId: "net",
					name: "NetBird",
					kind: "netbird",
					range: "10.88.0.0/16",
				},
			],
			origins: [{ label: "the public address", address: "198.51.100.7" }],
		} as CompileContext,
		state: { ...state, meshKinds: ["netbird"] },
		userRules,
	},
	{
		name: "headscale with its own range",
		context: {
			...base,
			meshSubnet: "100.100.0.0/16",
			meshSubnets: ["100.100.0.0/16"],
			controlAddress: "100.100.0.0/16",
			networks: [
				{
					providerId: "net",
					name: "Headscale",
					kind: "headscale",
					range: "100.100.0.0/16",
				},
			],
			origins: [{ label: "Headscale", address: "100.100.0.0/16" }],
		} as CompileContext,
		state: { ...state, meshKinds: ["headscale"], swarmActive: false },
		userRules,
	},
	{
		name: "no network at all",
		context: {
			...base,
			meshSubnet: null,
			meshSubnets: [],
			controlAddress: null,
			networks: [],
			origins: [{ label: "the public address", address: null }],
		} as CompileContext,
		state: { ...state, serverType: "build" },
		userRules,
	},
	{
		name: "multi-network switch on, one network active",
		context: {
			...base,
			multiNetwork: true,
			meshSubnet: "10.88.0.0/16",
			meshSubnets: ["10.88.0.0/16"],
			controlAddress: "10.88.0.0/16",
			controlAddresses: ["10.88.0.0/16"],
			networks: [
				{
					providerId: "net",
					name: "NetBird",
					kind: "netbird",
					range: "10.88.0.0/16",
				},
			],
			meshKinds: ["netbird"],
			origins: [{ label: "NetBird", address: "10.88.0.1" }],
		} as CompileContext,
		state: { ...state, meshKinds: ["netbird"] },
		userRules,
	},
	{
		name: "legacy context with only the subnet",
		context: {
			...base,
			meshSubnet: "100.64.0.0/10",
			controlAddress: "100.64.0.0/10",
		} as CompileContext,
		state: { ...state, meshKinds: ["tailscale"] },
		userRules,
	},
];
