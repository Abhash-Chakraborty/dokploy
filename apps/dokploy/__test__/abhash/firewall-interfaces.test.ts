import {
	buildRules,
	type CompileContext,
	type CompiledRule,
	type CompileState,
	interfaceScoped,
	pathOrigins,
	resolveRuleSource,
	wouldLockOut,
} from "@dokploy/server/services/abhash/firewall/compile";
import {
	guardOwnRule,
	render,
	renderDockerChain,
	renderUfwRules,
} from "@dokploy/server/services/abhash/firewall/render";
import {
	isInterfaceName,
	meshInterface,
} from "@dokploy/server/services/abhash/mesh/interfaces";
import { describe, expect, it } from "vitest";

const state = (overrides: Partial<CompileState> = {}): CompileState => ({
	disabledAutoRules: [],
	openDatabases: [],
	keptPorts: [],
	swarmActive: false,
	serverType: "deploy",
	databases: [{ port: 5432, name: "shop-db" }],
	meshKinds: ["netbird", "tailscale"],
	userRules: [],
	...overrides,
});

const base = { serverId: "s1", organizationId: "o1", sshPort: 22 };

/** NetBird preferred, Tailscale as the fallback; the server is on both. */
const twoNetworks: CompileContext = {
	...base,
	multiNetwork: true,
	meshSubnet: "10.88.0.0/16",
	meshSubnets: ["10.88.0.0/16", "100.64.0.0/10"],
	controlAddresses: ["10.88.0.0/16", "100.64.0.0/10"],
	controlNetworks: ["nb", "ts"],
	networks: [
		{
			providerId: "nb",
			name: "NetBird",
			kind: "netbird",
			range: "10.88.0.0/16",
			interface: "wt0",
		},
		{
			providerId: "ts",
			name: "Tailscale",
			kind: "tailscale",
			range: "100.64.0.0/10",
			interface: "tailscale0",
		},
	],
	meshNetworks: [
		{ providerId: "nb", range: "10.88.0.0/16", interface: "wt0" },
		{ providerId: "ts", range: "100.64.0.0/10", interface: "tailscale0" },
	],
	origins: [
		{ label: "NetBird", address: "10.88.0.1", interface: "wt0" },
		{ label: "Tailscale", address: "100.64.0.0/10", interface: "tailscale0" },
	],
};

describe("interface names", () => {
	it("accepts Linux interface names", () => {
		for (const name of ["wt0", "tailscale0", "nb-0", "ts_hs.1", "a"]) {
			expect(isInterfaceName(name), name).toBe(true);
		}
	});

	it("refuses anything that could reach a shell or isn't a valid name", () => {
		for (const name of [
			"",
			".",
			"..",
			"wt0 ",
			"wt0;reboot",
			"wt0' -j ACCEPT '",
			"$(id)",
			"`id`",
			"wt0\nufw disable",
			"eth0/1",
			"tailscale0123456", // 16 characters, one more than IFNAMSIZ allows
			"wt0:1",
		]) {
			expect(isInterfaceName(name), JSON.stringify(name)).toBe(false);
		}
		expect(isInterfaceName(undefined)).toBe(false);
		expect(isInterfaceName(7)).toBe(false);
	});

	it("defaults per client and never falls back from a bad stored name", () => {
		expect(meshInterface({ kind: "netbird", settings: null })).toBe("wt0");
		expect(meshInterface({ kind: "tailscale", settings: {} })).toBe(
			"tailscale0",
		);
		expect(meshInterface({ kind: "headscale", settings: {} })).toBe(
			"tailscale0",
		);
		expect(
			meshInterface({ kind: "netbird", settings: { interfaceName: "nb0" } }),
		).toBe("nb0");
		expect(
			meshInterface({
				kind: "netbird",
				settings: { interfaceName: "wt0; ufw disable" },
			}),
		).toBeNull();
		expect(meshInterface({ kind: "wireguard", settings: null })).toBeNull();
	});

	it("refuses to render a rule on an interface that isn't valid", () => {
		const rule: CompiledRule = {
			chain: "input",
			action: "allow",
			protocol: "tcp",
			port: "22",
			from: "10.88.0.0/16",
			interface: "wt0 -j ACCEPT",
			comment: "",
			origin: "user:x",
		};
		expect(() => renderUfwRules([rule])).toThrow(/interface/);
		expect(() => renderDockerChain([{ ...rule, chain: "docker" }])).toThrow(
			/interface/,
		);
	});
});

describe("several networks: rules match the interface too", () => {
	const rules = buildRules(twoNetworks, state());
	const rendered = render(rules);

	it("scopes only with the switch on and more than one network", () => {
		expect(interfaceScoped(twoNetworks)).toBe(true);
		expect(interfaceScoped({ ...twoNetworks, multiNetwork: false })).toBe(
			false,
		);
		expect(
			interfaceScoped({
				...twoNetworks,
				networks: twoNetworks.networks?.slice(0, 1),
			}),
		).toBe(false);
	});

	it("renders ufw rules with the interface and the range", () => {
		expect(rendered.ufw).toContain(
			"ufw allow in on wt0 from 10.88.0.0/16 to any port 22 proto tcp comment 'dokploy:auto:ssh'",
		);
		expect(rendered.ufw).toContain(
			"ufw allow in on tailscale0 from 100.64.0.0/10 to any port 22 proto tcp comment 'dokploy:auto:ssh'",
		);
		expect(rendered.ufw).toContain(
			"ufw allow in on wt0 from 10.88.0.0/16 to any port 4500 proto tcp comment 'dokploy:auto:monitoring'",
		);
		// Public services and the clients' own UDP ports stay on every interface.
		expect(rendered.ufw).toContain(
			"ufw allow from any to any port 443 proto tcp comment 'dokploy:auto:web-tls'",
		);
		expect(rendered.ufw).toContain(
			"ufw allow from any to any port 51820 proto udp comment 'dokploy:auto:mesh'",
		);
	});

	it("renders the published-port chain with -i before -s", () => {
		expect(rendered.dockerBlock).toContain(
			'-A DOKPLOY-FW -i wt0 -s 10.88.0.0/16 -p tcp -m conntrack --ctorigdstport 5432 -j RETURN -m comment --comment "dokploy:auto:database:shop-db"',
		);
		expect(rendered.dockerBlock).toContain(
			'-A DOKPLOY-FW -i tailscale0 -s 100.64.0.0/10 -p tcp -m conntrack --ctorigdstport 5432 -j RETURN -m comment --comment "dokploy:auto:database:shop-db"',
		);
		// Everyone else is still dropped, on any interface.
		expect(rendered.dockerBlock).toContain(
			'-A DOKPLOY-FW -p tcp -m conntrack --ctstate NEW -m conntrack --ctstate DNAT --ctorigdstport 5432 -j DROP -m comment --comment "dokploy:auto:database:shop-db:default-deny"',
		);
		// IPv4 ranges stay out of the IPv6 chain, which keeps the port closed.
		expect(rendered.dockerBlock6).not.toContain("-i wt0");
		expect(rendered.dockerBlock6).toContain("--ctorigdstport 5432 -j DROP");
	});

	it("never leaves a rule from a network without its interface", () => {
		for (const rule of rules) {
			if (rule.from === "any") continue;
			expect(rule.interface, rule.origin).toMatch(/^(wt0|tailscale0)$/);
		}
	});

	it("the generic mesh source is one rule per network", async () => {
		expect(await resolveRuleSource({ kind: "mesh" }, twoNetworks)).toEqual([
			{ from: "10.88.0.0/16", interface: "wt0" },
			{ from: "100.64.0.0/10", interface: "tailscale0" },
		]);
	});

	it("a per-network source is that network's interface and range", async () => {
		expect(
			await resolveRuleSource({ kind: "mesh", providerId: "nb" }, twoNetworks),
		).toEqual([{ from: "10.88.0.0/16", interface: "wt0" }]);
		expect(
			await resolveRuleSource({ kind: "mesh", providerId: "ts" }, twoNetworks),
		).toEqual([{ from: "100.64.0.0/10", interface: "tailscale0" }]);
	});

	it("an unknown network or interface still matches nothing", async () => {
		expect(
			await resolveRuleSource(
				{ kind: "mesh", providerId: "gone" },
				twoNetworks,
			),
		).toEqual([]);
		expect(
			await resolveRuleSource({ kind: "mesh", providerId: "" }, twoNetworks),
		).toEqual([]);
		const broken: CompileContext = {
			...twoNetworks,
			meshNetworks: [
				{ providerId: "nb", range: "10.88.0.0/16", interface: null },
				{ providerId: "ts", range: "100.64.0.0/10", interface: "tailscale0" },
			],
		};
		expect(
			await resolveRuleSource({ kind: "mesh", providerId: "nb" }, broken),
		).toEqual([]);
		expect(await resolveRuleSource({ kind: "mesh" }, broken)).toEqual([
			{ from: "100.64.0.0/10", interface: "tailscale0" },
		]);
	});

	it("a network whose interface isn't known never opens anything wider", () => {
		const unknown: CompileContext = {
			...twoNetworks,
			meshNetworks: [
				{ providerId: "nb", range: "10.88.0.0/16", interface: null },
			],
			controlNetworks: ["nb"],
		};
		const closed = buildRules(
			unknown,
			state({
				keptPorts: [
					{
						protocol: "tcp",
						port: 8443,
						chain: "docker",
						scope: "mesh",
						process: "app",
						keptAt: "2026-12-01T00:00:00.000Z",
					},
				],
			}),
		);
		// Nothing but the public web ports and the client ports from anywhere.
		expect(
			closed
				.filter((rule) => rule.from === "any" && rule.action !== "deny")
				.map((rule) => rule.origin),
		).toEqual(["auto:web", "auto:web-tls", "auto:mesh", "auto:mesh"]);
		// Published ports are dropped rather than left open past ufw.
		expect(
			closed
				.filter((rule) => rule.chain === "docker")
				.map((rule) => rule.action),
		).toEqual(["deny", "deny"]);
		// And the guard won't apply a ruleset without SSH for Dokploy.
		expect(wouldLockOut(closed, unknown)).toMatch(/SSH/);
	});
});

describe("Tailscale only and Headscale only are told apart", () => {
	const tsHs = (
		member: { providerId: string; interface: string }[],
	): CompileContext => ({
		...base,
		multiNetwork: true,
		meshSubnet: "100.64.0.0/10",
		meshSubnets: ["100.64.0.0/10"],
		networks: [
			{
				providerId: "ts",
				name: "Tailscale",
				kind: "tailscale",
				range: "100.64.0.0/10",
				interface: "tailscale0",
			},
			{
				providerId: "hs",
				name: "Headscale",
				kind: "headscale",
				range: "100.64.0.0/10",
				interface: "ts-hs0",
			},
		],
		meshNetworks: member.map((entry) => ({
			...entry,
			range: "100.64.0.0/10",
		})),
	});
	const onlyFrom = (providerId: string) => ({
		kind: "mesh" as const,
		providerId,
	});
	const ufw = async (context: CompileContext, providerId: string) =>
		renderUfwRules(
			buildRules(
				context,
				state({
					databases: [],
					userRules: [
						{
							id: providerId,
							chain: "input",
							action: "allow",
							protocol: "tcp",
							port: "9100",
							comment: "",
							from: await resolveRuleSource(onlyFrom(providerId), context),
						},
					],
				}),
			).filter((rule) => rule.origin.startsWith("user:")),
		);

	it("a server in Tailscale gets the Tailscale rule and not the Headscale one", async () => {
		const context = tsHs([{ providerId: "ts", interface: "tailscale0" }]);
		expect(await ufw(context, "ts")).toEqual([
			"ufw allow in on tailscale0 from 100.64.0.0/10 to any port 9100 proto tcp comment 'dokploy:user:ts'",
		]);
		expect(await ufw(context, "hs")).toEqual([]);
	});

	it("a server in Headscale gets only the Headscale rule", async () => {
		const context = tsHs([{ providerId: "hs", interface: "ts-hs0" }]);
		expect(await ufw(context, "hs")).toEqual([
			"ufw allow in on ts-hs0 from 100.64.0.0/10 to any port 9100 proto tcp comment 'dokploy:user:hs'",
		]);
		expect(await ufw(context, "ts")).toEqual([]);
	});

	it("on a server in both, each rule names its own interface", async () => {
		const context = tsHs([
			{ providerId: "ts", interface: "tailscale0" },
			{ providerId: "hs", interface: "ts-hs0" },
		]);
		const [ts] = await ufw(context, "ts");
		const [hs] = await ufw(context, "hs");
		expect(ts).toContain("in on tailscale0 ");
		expect(hs).toContain("in on ts-hs0 ");
		expect(ts).not.toBe(hs);
	});
});

const ssh = (
	from: string,
	on?: string,
	action: CompiledRule["action"] = "allow",
): CompiledRule => ({
	chain: "input",
	action,
	protocol: "tcp",
	port: "22",
	from,
	...(on ? { interface: on } : {}),
	comment: "",
	origin: "user:x",
});

describe("lock-out guard with interface rules", () => {
	it("passes when each path's interface and address are allowed", () => {
		expect(
			wouldLockOut(
				[ssh("10.88.0.0/16", "wt0"), ssh("100.64.0.0/10", "tailscale0")],
				twoNetworks,
			),
		).toBeNull();
	});

	it("an allow on another interface doesn't cover Dokploy's path", () => {
		expect(
			wouldLockOut(
				[ssh("10.88.0.0/16", "tailscale0"), ssh("100.64.0.0/10", "tailscale0")],
				twoNetworks,
			),
		).toBe("No SSH rule covers the address Dokploy connects from over NetBird");
	});

	it("a deny on Dokploy's interface catches it; on another one it doesn't", () => {
		const allows = [
			ssh("10.88.0.0/16", "wt0"),
			ssh("100.64.0.0/10", "tailscale0"),
		];
		expect(
			wouldLockOut([ssh("10.88.0.1", "wt0", "deny"), ...allows], twoNetworks),
		).toMatch(/blocks SSH .* over NetBird/);
		expect(
			wouldLockOut(
				[ssh("10.88.0.1", "tailscale0", "deny"), ...allows],
				twoNetworks,
			),
		).toBeNull();
		// A deny without an interface still catches every path it covers.
		expect(
			wouldLockOut(
				[ssh("10.88.0.1", undefined, "deny"), ...allows],
				twoNetworks,
			),
		).toMatch(/over NetBird/);
	});

	it("a path whose interface isn't known is only covered by rules for every interface", () => {
		const unknownVia: CompileContext = {
			...twoNetworks,
			origins: [{ label: "NetBird", address: "10.88.0.1", interface: null }],
		};
		expect(wouldLockOut([ssh("10.88.0.0/16", "wt0")], unknownVia)).toMatch(
			/No SSH rule covers/,
		);
		expect(wouldLockOut([ssh("10.88.0.0/16")], unknownVia)).toBeNull();
		// And any deny over its address may catch it.
		expect(
			wouldLockOut(
				[ssh("10.88.0.0/16", "tailscale0", "deny"), ssh("10.88.0.0/16")],
				unknownVia,
			),
		).toMatch(/blocks SSH/);
	});

	it("the public address isn't covered by a rule for a mesh interface", () => {
		const withPublic: CompileContext = {
			...twoNetworks,
			origins: [
				...(twoNetworks.origins ?? []),
				{ label: "the public address", address: "198.51.100.7" },
			],
		};
		expect(
			wouldLockOut(
				[
					ssh("10.88.0.0/16", "wt0"),
					ssh("100.64.0.0/10", "tailscale0"),
					ssh("198.51.100.0/24", "wt0"),
				],
				withPublic,
			),
		).toMatch(/over the public address/);
	});

	it("the compiled rules of two networks pass the guard", () => {
		expect(
			wouldLockOut(buildRules(twoNetworks, state()), twoNetworks),
		).toBeNull();
	});

	it("each network path carries its interface into the guard", () => {
		expect(
			pathOrigins({
				candidates: [
					{
						address: "10.88.0.5",
						network: "NetBird",
						providerId: "nb",
						kind: "netbird",
					},
					{
						address: "203.0.113.5",
						network: null,
						providerId: null,
						kind: null,
					},
				],
				networks: [
					{
						providerId: "nb",
						name: "NetBird",
						range: "10.88.0.0/16",
						controlIp: "10.88.0.1",
						interface: "wt0",
					},
				],
				serverIp: "198.51.100.7",
				multiNetwork: true,
				meshSubnet: "10.88.0.0/16",
			}),
		).toEqual([
			{ label: "NetBird", address: "10.88.0.1", interface: "wt0" },
			{ label: "the public address", address: "198.51.100.7" },
		]);
	});
});

describe("the owner's own rules", () => {
	it("an interface rule only gives way to the owner's rule on that interface", () => {
		const line =
			"ufw allow in on wt0 from 10.88.0.0/16 to any port 22 proto tcp comment 'dokploy:auto:ssh'";
		const guarded = guardOwnRule(line);
		expect(guarded).toContain(
			"grep -Eq '^ufw [a-z]+ in on wt0 from 10\\.88\\.0\\.0\\/16 to any port 22( proto tcp)?( |$)'",
		);
		expect(guarded.endsWith(`else ${line}; fi`)).toBe(true);
	});

	it("rules without an interface are guarded exactly as before", () => {
		expect(
			guardOwnRule(
				"ufw allow from 10.88.0.0/16 to any port 22 proto tcp comment 'dokploy:auto:ssh'",
			),
		).toBe(
			"if grep -Eq '^ufw [a-z]+ (in )?from 10\\.88\\.0\\.0\\/16 to any port 22( proto tcp)?( |$)' \"$DIR/own.rules\"; then echo \"kept the owner's rule for 22/tcp\"; else ufw allow from 10.88.0.0/16 to any port 22 proto tcp comment 'dokploy:auto:ssh'; fi",
		);
	});
});
