import {
	buildRules,
	type CompileContext,
	type CompiledRule,
	type CompileState,
	pathOrigins,
	resolveRuleSource,
	wouldLockOut,
} from "@dokploy/server/services/abhash/firewall/compile";
import type { PathCandidate } from "@dokploy/server/services/abhash/ssh/paths";
import { describe, expect, it } from "vitest";

const state = (overrides: Partial<CompileState> = {}): CompileState => ({
	disabledAutoRules: [],
	openDatabases: [],
	keptPorts: [
		{
			protocol: "tcp",
			port: 9000,
			chain: "input",
			scope: "mesh",
			process: "minio",
			keptAt: "2026-12-01T00:00:00.000Z",
		},
	],
	swarmActive: true,
	serverType: "deploy",
	databases: [{ port: 5432, name: "shop-db" }],
	meshKinds: ["tailscale"],
	userRules: [],
	...overrides,
});

const base = { serverId: "s1", organizationId: "o1", sshPort: 22 };

/**
 * What v0.52 produced for a server on one Tailscale network that Dokploy
 * reaches over the mesh, written out by hand from that version's code.
 */
const BEFORE: Omit<CompiledRule, "comment">[] = [
	{
		chain: "input",
		action: "allow",
		protocol: "tcp",
		port: "9000",
		from: "100.64.0.0/10",
		origin: "kept:tcp-9000",
	},
	{
		chain: "input",
		action: "allow",
		protocol: "tcp",
		port: "22",
		from: "100.64.0.0/10",
		origin: "auto:ssh",
	},
	{
		chain: "input",
		action: "allow",
		protocol: "tcp",
		port: "80",
		from: "any",
		origin: "auto:web",
	},
	{
		chain: "input",
		action: "allow",
		protocol: "tcp",
		port: "443",
		from: "any",
		origin: "auto:web-tls",
	},
	{
		chain: "input",
		action: "allow",
		protocol: "tcp",
		port: "2377",
		from: "100.64.0.0/10",
		origin: "auto:swarm",
	},
	{
		chain: "input",
		action: "allow",
		protocol: "tcp",
		port: "7946",
		from: "100.64.0.0/10",
		origin: "auto:swarm",
	},
	{
		chain: "input",
		action: "allow",
		protocol: "udp",
		port: "7946",
		from: "100.64.0.0/10",
		origin: "auto:swarm",
	},
	{
		chain: "input",
		action: "allow",
		protocol: "udp",
		port: "4789",
		from: "100.64.0.0/10",
		origin: "auto:swarm",
	},
	{
		chain: "input",
		action: "allow",
		protocol: "tcp",
		port: "4500",
		from: "100.64.0.0/10",
		origin: "auto:monitoring",
	},
	{
		chain: "input",
		action: "allow",
		protocol: "udp",
		port: "41641",
		from: "any",
		origin: "auto:mesh",
	},
	{
		chain: "docker",
		action: "allow",
		protocol: "tcp",
		port: "5432",
		from: "100.64.0.0/10",
		origin: "auto:database:shop-db",
	},
];

const strip = (rules: CompiledRule[]) =>
	rules.map(({ comment: _comment, ...rest }) => rest);

describe("one network: firewall output is unchanged", () => {
	const legacy: CompileContext = {
		...base,
		meshSubnet: "100.64.0.0/10",
		controlAddress: "100.64.0.0/10",
	};

	it("matches what v0.52 produced", () => {
		expect(strip(buildRules(legacy, state()))).toEqual(BEFORE);
	});

	it("is the same when the context also lists the one network", () => {
		const single: CompileContext = {
			...legacy,
			meshSubnets: ["100.64.0.0/10"],
			networks: [
				{
					providerId: "ts",
					name: "Tailscale",
					kind: "tailscale",
					range: "100.64.0.0/10",
				},
			],
			origins: [{ label: "Tailscale", address: "100.100.1.1" }],
		};
		expect(buildRules(single, state())).toEqual(buildRules(legacy, state()));
	});

	it("still rate-limits SSH from anywhere with no mesh", () => {
		const rules = buildRules({ ...base }, state({ keptPorts: [] }));
		expect(rules.find((rule) => rule.origin === "auto:ssh")).toMatchObject({
			action: "limit",
			from: "any",
		});
		expect(rules.some((rule) => rule.origin === "auto:mesh")).toBe(false);
	});

	it("gives the same lock-out answer as before without path origins", () => {
		const rules = buildRules(legacy, state());
		expect(wouldLockOut(rules, legacy)).toBeNull();
		const cut = rules.filter((rule) => rule.origin !== "auto:ssh");
		expect(wouldLockOut(cut, legacy)).toBe(
			"No rule allows SSH; that would lock Dokploy out",
		);
	});
});

const twoNetworks: CompileContext = {
	...base,
	meshSubnet: "10.88.0.0/16",
	meshSubnets: ["10.88.0.0/16", "100.64.0.0/10"],
	controlAddresses: ["10.88.0.0/16", "100.64.0.0/10"],
	networks: [
		{
			providerId: "nb",
			name: "NetBird",
			kind: "netbird",
			range: "10.88.0.0/16",
		},
		{
			providerId: "ts",
			name: "Tailscale",
			kind: "tailscale",
			range: "100.64.0.0/10",
		},
	],
	meshKinds: ["netbird", "tailscale"],
};

describe("two networks", () => {
	const rules = buildRules(
		twoNetworks,
		state({ meshKinds: ["netbird", "tailscale"] }),
	);

	it("allows SSH, Swarm and databases from both ranges", () => {
		const from = (origin: string) =>
			rules.filter((rule) => rule.origin === origin).map((rule) => rule.from);
		expect(from("auto:ssh")).toEqual(["10.88.0.0/16", "100.64.0.0/10"]);
		expect(new Set(from("auto:swarm"))).toEqual(
			new Set(["10.88.0.0/16", "100.64.0.0/10"]),
		);
		expect(from("auto:database:shop-db")).toEqual([
			"10.88.0.0/16",
			"100.64.0.0/10",
		]);
		expect(from("kept:tcp-9000")).toEqual(["10.88.0.0/16", "100.64.0.0/10"]);
	});

	it("opens both clients' UDP ports", () => {
		expect(
			rules
				.filter((rule) => rule.origin === "auto:mesh")
				.map((rule) => rule.port),
		).toEqual(["51820", "41641"]);
	});

	it("never opens anything mesh-only to anywhere", () => {
		for (const rule of rules) {
			if (["auto:web", "auto:web-tls", "auto:mesh"].includes(rule.origin)) {
				continue;
			}
			expect(rule.from, rule.origin).not.toBe("any");
		}
	});
});

describe("rule sources", () => {
	it("mesh means any active network of this server", async () => {
		expect(await resolveRuleSource({ kind: "mesh" }, twoNetworks)).toEqual([
			{ from: "10.88.0.0/16" },
			{ from: "100.64.0.0/10" },
		]);
		expect(
			await resolveRuleSource(
				{ kind: "mesh" },
				{ ...base, meshSubnet: "100.64.0.0/10" },
			),
		).toEqual([{ from: "100.64.0.0/10" }]);
	});

	it("a per-network source is that network's range only", async () => {
		expect(
			await resolveRuleSource({ kind: "mesh", providerId: "ts" }, twoNetworks),
		).toEqual([{ from: "100.64.0.0/10" }]);
		expect(
			await resolveRuleSource({ kind: "mesh", providerId: "nb" }, twoNetworks),
		).toEqual([{ from: "10.88.0.0/16" }]);
	});

	it("an unknown network matches nothing instead of anywhere", async () => {
		expect(
			await resolveRuleSource(
				{ kind: "mesh", providerId: "gone" },
				twoNetworks,
			),
		).toEqual([]);
		expect(
			await resolveRuleSource({ kind: "mesh", providerId: "nb" }, { ...base }),
		).toEqual([]);
		// An empty id is still a scoped rule, not "every network".
		expect(
			await resolveRuleSource({ kind: "mesh", providerId: "" }, twoNetworks),
		).toEqual([]);
	});

	it("a network with a public or catch-all range matches nothing", async () => {
		for (const range of ["0.0.0.0/0", "8.8.0.0/16", "any"]) {
			const context: CompileContext = {
				...base,
				networks: [
					{ providerId: "evil", name: "Evil", kind: "netbird", range },
				],
			};
			expect(
				await resolveRuleSource({ kind: "mesh", providerId: "evil" }, context),
				range,
			).toEqual([]);
		}
	});

	it("drops a written rule whose source resolves to nothing", () => {
		const rules = buildRules(
			{ ...base },
			state({
				keptPorts: [],
				userRules: [
					{
						id: "r1",
						chain: "input",
						action: "allow",
						protocol: "tcp",
						port: "5432",
						comment: "",
						from: [],
					},
				],
			}),
		);
		expect(rules.some((rule) => rule.origin === "user:r1")).toBe(false);
	});
});

const sshFrom = (from: string, action: CompiledRule["action"] = "allow") =>
	({
		chain: "input",
		action,
		protocol: "tcp",
		port: "22",
		from,
		comment: "",
		origin: "user:x",
	}) as CompiledRule;

describe("lock-out guard with failover paths", () => {
	const context: CompileContext = {
		...base,
		meshSubnet: "10.88.0.0/16",
		origins: [
			{ label: "NetBird", address: "10.88.0.1" },
			{ label: "Tailscale", address: "100.100.1.1" },
		],
	};

	it("passes when every path Dokploy may use can reach SSH", () => {
		expect(
			wouldLockOut(
				[sshFrom("10.88.0.0/16"), sshFrom("100.64.0.0/10")],
				context,
			),
		).toBeNull();
	});

	it("reports rules that keep the preferred path but cut the Tailscale fallback", () => {
		expect(wouldLockOut([sshFrom("10.88.0.0/16")], context)).toBe(
			"No SSH rule covers the address Dokploy connects from over Tailscale",
		);
	});

	it("reports a deny that catches a fallback path first", () => {
		expect(
			wouldLockOut(
				[
					sshFrom("100.100.1.1", "deny"),
					sshFrom("10.88.0.0/16"),
					sshFrom("100.64.0.0/10"),
				],
				context,
			),
		).toMatch(/blocks SSH .* over Tailscale/);
	});

	it("reports a deny over part of a fallback range when Dokploy's address there is unknown", () => {
		const unknownPeer: CompileContext = {
			...context,
			origins: [
				{ label: "NetBird", address: "10.88.0.1" },
				{ label: "Tailscale", address: "100.64.0.0/10" },
			],
		};
		const rules = [
			sshFrom("100.100.0.0/16", "deny"),
			sshFrom("10.88.0.0/16"),
			sshFrom("100.64.0.0/10"),
		];
		expect(wouldLockOut(rules, unknownPeer)).toMatch(
			/blocks SSH .* over Tailscale/,
		);
		// With one path the old first-match answer stays.
		expect(
			wouldLockOut(rules, {
				...unknownPeer,
				origins: [{ label: "the mesh", address: "100.64.0.0/10" }],
			}),
		).toBeNull();
	});

	it("checks Dokploy's own peer address, not just the range", () => {
		expect(
			wouldLockOut(
				[
					sshFrom("10.88.0.1", "deny"),
					sshFrom("10.88.0.0/16"),
					sshFrom("100.64.0.0/10"),
				],
				context,
			),
		).toMatch(/over NetBird/);
		// A deny for another peer leaves Dokploy's own address alone.
		expect(
			wouldLockOut(
				[
					sshFrom("10.88.0.9", "deny"),
					sshFrom("10.88.0.0/16"),
					sshFrom("100.64.0.0/10"),
				],
				context,
			),
		).toBeNull();
	});

	it("needs a rule from anywhere for a path whose source is unknown", () => {
		const unknown: CompileContext = {
			...base,
			origins: [
				{ label: "NetBird", address: "10.88.0.1" },
				{ label: "the public address", address: null },
			],
		};
		expect(wouldLockOut([sshFrom("10.88.0.0/16")], unknown)).toMatch(
			/over the public address/,
		);
		expect(wouldLockOut([sshFrom("any")], unknown)).toBeNull();
	});
});

const candidate = (
	address: string,
	network: string | null,
	providerId: string | null,
): PathCandidate => ({
	address,
	network,
	providerId,
	kind: providerId === "nb" ? "netbird" : providerId ? "tailscale" : null,
});

describe("where Dokploy connects from on each path", () => {
	const networks = [
		{
			providerId: "nb",
			name: "NetBird",
			range: "10.88.0.0/16",
			controlIp: "10.88.0.1",
		},
		{
			providerId: "ts",
			name: "Tailscale",
			range: "100.64.0.0/10",
			controlIp: null,
		},
	];

	it("uses Dokploy's own peer address, else the network's range", () => {
		expect(
			pathOrigins({
				candidates: [
					candidate("10.88.0.5", "NetBird", "nb"),
					candidate("100.90.0.5", "Tailscale", "ts"),
				],
				networks,
				serverIp: "203.0.113.1",
				multiNetwork: true,
				meshSubnet: "10.88.0.0/16",
			}),
		).toEqual([
			{ label: "NetBird", address: "10.88.0.1" },
			{ label: "Tailscale", address: "100.64.0.0/10" },
		]);
	});

	it("labels a server registered by its Tailscale address as Tailscale", () => {
		expect(
			pathOrigins({
				candidates: [candidate("100.90.0.5", null, null)],
				networks,
				serverIp: null,
				multiNetwork: false,
				meshSubnet: "100.64.0.0/10",
			}),
		).toEqual([{ label: "Tailscale", address: "100.64.0.0/10" }]);
	});

	it("uses Dokploy's public IP for a public path", () => {
		const origins = (serverIp: string | null, multiNetwork: boolean) =>
			pathOrigins({
				candidates: [candidate("203.0.113.50", null, null)],
				networks: [],
				serverIp,
				multiNetwork,
				meshSubnet: "100.64.0.0/10",
			});
		expect(origins("198.51.100.7", false)).toEqual([
			{ label: "the public address", address: "198.51.100.7" },
		]);
		// One network and no known IP: the mesh range stands in, as before.
		expect(origins(null, false)[0]?.address).toBe("100.64.0.0/10");
		// Several networks: an unknown public source needs a rule from anywhere.
		expect(origins(null, true)[0]?.address).toBeNull();
	});
});
