import type { CompiledRule } from "@dokploy/server/services/abhash/firewall/compile";
import {
	auditSnapshot,
	confirmedRegressions,
	decideApply,
	describeRegressions,
	diffSnapshots,
	expectedState,
	type InternalResult,
	internalDropDelta,
	type PublishedResult,
	parseCounters,
	parseInternalProbes,
	parseInventory,
	planInternalProbes,
	planPublishedProbes,
	probeScript,
	type Snapshot,
} from "@dokploy/server/services/abhash/firewall/reachability-logic";
import {
	BRIDGE_INTERFACES,
	render,
	renderDockerChain,
	rollbackNowScript,
	withoutAccounting,
} from "@dokploy/server/services/abhash/firewall/render";
import { describe, expect, it } from "vitest";

// What inventoryScript() printed on saits-monitor, trimmed.
const INVENTORY = `C|incidents-engine|saits-monitoring_default|saits-monitoring_default=172.18.0.3 |8787/tcp@100.79.168.115@8787 |8787/tcp |8787 |
C|incidents-dashboard|saits-monitoring_default|saits-monitoring_default=172.18.0.2 |3000/tcp@100.79.168.115@3000 |3000/tcp |3000 |
C|gatus|saits-monitoring_default|saits-monitoring_default=172.18.0.4 |8080/tcp@100.79.168.115@8080 |8080/tcp |8080 |
C|dokploy-traefik|bridge|bridge=172.17.0.2 dokploy-network=10.0.1.8 saits-monitoring_default=172.18.0.5 |443/tcp@0.0.0.0@443 443/tcp@::@443 443/udp@0.0.0.0@443 80/tcp@0.0.0.0@80 80/tcp@::@80 |443/tcp 443/udp 80/tcp |80 443 8080 |
C|freigabe|freigabe_freigabe|freigabe_freigabe=172.19.0.2 |3270/tcp@127.0.0.1@3270 |3270/tcp |3270 |
C|netbird-postgres|netbird_internal|netbird_internal=172.22.0.2 ||5432/tcp ||
C|netbird-server|dokploy-network|dokploy-network=10.0.1.12 netbird_internal=172.22.0.3 |3478/udp@0.0.0.0@3478 |3478/udp |80 9000 |
C|host-agent|host|||9100/tcp |9100 |
N|bridge
N|docker_gwbridge
N|freigabe_freigabe
N|netbird_internal
N|saits-monitoring_default
S|web-app|*:3001->3000/tcp
I|alpine:3
END`;

const PUBLIC = "187.127.84.181";
const PROBER = "179.198.205.74";

const rule = (overrides: Partial<CompiledRule>): CompiledRule => ({
	chain: "docker",
	action: "allow",
	protocol: "tcp",
	port: "8787",
	from: "100.64.0.0/10",
	comment: "",
	origin: "user:x",
	...overrides,
});

const snapshot = (
	internal: InternalResult[],
	published: PublishedResult[] = [],
): Snapshot => ({
	takenAt: "2026-12-14T00:00:00.000Z",
	internal,
	published,
	notes: [],
});

const engine = (ok: boolean): InternalResult => ({
	network: "saits-monitoring_default",
	container: "incidents-engine",
	address: "172.18.0.3",
	port: 8787,
	ok,
});

const port = (
	portNumber: number,
	state: PublishedResult["state"],
	scope: PublishedResult["scope"] = "public",
): PublishedResult => ({
	address: scope === "public" ? PUBLIC : "100.79.168.115",
	hostIp: scope === "public" ? "0.0.0.0" : "100.79.168.115",
	port: portNumber,
	scope,
	owners: ["dokploy-traefik"],
	state,
});

describe("inventory", () => {
	const inventory = parseInventory(INVENTORY);

	it("reads containers, networks, swarm ports and the probe image", () => {
		expect(inventory.containers).toHaveLength(8);
		const traefik = inventory.containers.find(
			(entry) => entry.name === "dokploy-traefik",
		);
		expect(traefik?.networks["saits-monitoring_default"]).toBe("172.18.0.5");
		expect(traefik?.listening).toEqual([80, 443, 8080]);
		expect(traefik?.published).toContainEqual({
			containerPort: 443,
			protocol: "tcp",
			hostIp: "0.0.0.0",
			hostPort: 443,
		});
		expect(inventory.services).toEqual([
			{ name: "web-app", hostPort: 3001, protocol: "tcp" },
		]);
		expect(inventory.image).toBe("alpine:3");
		expect(inventory.docker).toBe(true);
	});

	it("probes every container port on user networks, not the default bridge", () => {
		const targets = planInternalProbes(inventory);
		expect(targets).toContainEqual({
			network: "saits-monitoring_default",
			container: "incidents-engine",
			address: "172.18.0.3",
			port: 8787,
		});
		expect(targets.some((target) => target.network === "bridge")).toBe(false);
		// A single container on a network has nobody to be reached by.
		expect(
			targets.some((target) => target.network === "freigabe_freigabe"),
		).toBe(false);
		// Nothing listens in the postgres container here, so its image's
		// exposed port stands in.
		expect(targets).toContainEqual({
			network: "netbird_internal",
			container: "netbird-postgres",
			address: "172.22.0.2",
			port: 5432,
		});
		expect(targets.some((target) => target.container === "host-agent")).toBe(
			false,
		);
	});

	it("caps the probes", () => {
		const targets = planInternalProbes(inventory, {
			perNetwork: 2,
			internal: 3,
			networks: 20,
			published: 64,
			timeoutSeconds: 2,
		});
		expect(targets).toHaveLength(3);
	});

	it("tries published TCP ports on the public or mesh address, never loopback or UDP", () => {
		const targets = planPublishedProbes(inventory, PUBLIC);
		const keys = targets.map(
			(target) => `${target.scope} ${target.address}:${target.port}`,
		);
		expect(keys).toEqual([
			`public ${PUBLIC}:80`,
			`public ${PUBLIC}:443`,
			"mesh 100.79.168.115:3000",
			`public ${PUBLIC}:3001`,
			"mesh 100.79.168.115:8080",
			"mesh 100.79.168.115:8787",
		]);
		expect(
			planPublishedProbes(inventory, null).map((target) => target.scope),
		).toEqual(["mesh", "mesh", "mesh"]);
	});

	it("reads probe output and counts a missing answer as a failure", () => {
		const targets = planInternalProbes(inventory).slice(0, 2);
		const out = `P|${targets[0]?.network}|OK ${targets[0]?.address}:${targets[0]?.port}\nEND`;
		const results = parseInternalProbes(out, targets);
		expect(results.map((entry) => entry.ok)).toEqual([true, false]);
	});

	it("writes only checked names and addresses into the probe script", () => {
		const script = probeScript(
			[
				{
					network: "good_net",
					container: "a",
					address: "172.18.0.3",
					port: 80,
				},
				{
					network: "bad;rm -rf /",
					container: "b",
					address: "172.18.0.4",
					port: 80,
				},
				{ network: "good_net", container: "c", address: "$(id)", port: 80 },
			],
			"alpine:3",
		);
		expect(script).toContain("probe 'good_net' 172.18.0.3:80 &");
		expect(script).not.toContain("rm -rf");
		expect(script).not.toContain("$(id)");
		expect(() => probeScript([], "alpine:3; reboot")).toThrow();
		// Without an image on the server it pulls a pinned one first.
		expect(probeScript([], null)).toContain("docker pull -q");
	});
});

describe("what the rules expect from outside", () => {
	it("leaves a port without rules open", () => {
		expect(expectedState([], port(443, "open"), PROBER)).toBe("open");
	});

	it("closes a port allowed only from the mesh to the internet", () => {
		const rules = [rule({ port: "5432" })];
		expect(expectedState(rules, port(5432, "open"), PROBER)).toBe("closed");
		expect(
			expectedState(rules, { ...port(5432, "open", "mesh") }, PROBER),
		).toBe("open");
	});

	it("follows the first rule that matches, like the chain", () => {
		const rules = [
			rule({ port: "8000:8010", action: "deny", from: `${PROBER}/32` }),
			rule({ port: "8000:8010", from: "any" }),
		];
		expect(expectedState(rules, port(8005, "open"), PROBER)).toBe("closed");
		expect(expectedState(rules, port(8005, "open"), "198.51.100.1")).toBe(
			"open",
		);
	});

	it("ignores interface rules for internet traffic", () => {
		const rules = [
			rule({ port: "9000", from: "any", interface: "tailscale0" }),
		];
		expect(expectedState(rules, port(9000, "open"), PROBER)).toBe("closed");
	});

	it("can't say without Dokploy's own address", () => {
		expect(expectedState([rule({ port: "80" })], port(80, "open"), null)).toBe(
			"unknown",
		);
	});
});

describe("comparing snapshots around an apply", () => {
	it("catches the saits-monitor incident: gatus can no longer reach the engine", () => {
		const { regressions } = diffSnapshots(
			snapshot([engine(true)]),
			snapshot([engine(false)]),
			[rule({ port: "8787" })],
			PROBER,
		);
		expect(regressions).toHaveLength(1);
		expect(regressions[0]?.kind).toBe("internal-lost");
		expect(describeRegressions(regressions)).toBe(
			"incidents-engine:8787 can no longer be reached from other containers on saits-monitoring_default",
		);
		expect(decideApply(regressions, false)).toBe("rolled-back");
		expect(decideApply(regressions, true)).toBe("applied-anyway");
	});

	it("ignores what failed before and containers that went away", () => {
		const { regressions } = diffSnapshots(
			snapshot([engine(false), { ...engine(true), container: "gone" }]),
			snapshot([engine(false)]),
			[],
			PROBER,
		);
		expect(regressions).toEqual([]);
		expect(decideApply(regressions, false)).toBe("passed");
	});

	it("flags an allowed published port that stopped answering", () => {
		const { regressions } = diffSnapshots(
			snapshot([], [port(443, "open")]),
			snapshot([], [port(443, "timeout")]),
			[],
			PROBER,
		);
		expect(regressions.map((entry) => entry.kind)).toEqual([
			"published-closed",
		]);
		expect(regressions[0]?.message).toContain("port 443 (dokploy-traefik)");
	});

	it("accepts a port the new rules close on purpose", () => {
		const { regressions } = diffSnapshots(
			snapshot([], [port(5432, "open")]),
			snapshot([], [port(5432, "timeout")]),
			[rule({ port: "5432" })],
			PROBER,
		);
		expect(regressions).toEqual([]);
	});

	it("flags a port that should be blocked and now answers", () => {
		const { regressions, warnings } = diffSnapshots(
			snapshot([], [port(5432, "timeout")]),
			snapshot([], [port(5432, "open")]),
			[rule({ port: "5432" })],
			PROBER,
		);
		expect(regressions.map((entry) => entry.kind)).toEqual([
			"published-exposed",
		]);
		expect(warnings).toEqual([]);
	});

	it("only warns about a port that was already open and still is", () => {
		const { regressions, warnings } = diffSnapshots(
			snapshot([], [port(5432, "open")]),
			snapshot([], [port(5432, "open")]),
			[rule({ port: "5432" })],
			PROBER,
		);
		expect(regressions).toEqual([]);
		expect(warnings.map((entry) => entry.kind)).toEqual(["published-exposed"]);
	});

	it("rolls back only for what the second check confirms", () => {
		const first = diffSnapshots(
			snapshot([engine(true), { ...engine(true), port: 9000 }]),
			snapshot([engine(false), { ...engine(false), port: 9000 }]),
			[],
			PROBER,
		).regressions;
		const second = diffSnapshots(
			snapshot([engine(true), { ...engine(true), port: 9000 }]),
			snapshot([engine(false), { ...engine(true), port: 9000 }]),
			[],
			PROBER,
		).regressions;
		const confirmed = confirmedRegressions(first, second);
		expect(confirmed.map((entry) => entry.port)).toEqual([8787]);
		expect(decideApply(confirmedRegressions(first, []), false)).toBe("passed");
	});

	it("names the first few and counts the rest", () => {
		const many = Array.from({ length: 6 }, (_, index) => ({
			kind: "internal-lost" as const,
			container: `c${index}`,
			port: 80,
			message: `c${index}:80 lost`,
		}));
		expect(describeRegressions(many)).toBe(
			"c0:80 lost; c1:80 lost; c2:80 lost; c3:80 lost; and 2 more",
		);
	});
});

describe("a check without an apply", () => {
	const inventory = parseInventory(INVENTORY);

	it("reports a listening port its own network can't reach", () => {
		const findings = auditSnapshot(
			snapshot([engine(false)]),
			inventory,
			[],
			PROBER,
		);
		expect(findings.map((entry) => entry.message)).toEqual([
			"incidents-engine:8787 listens but can't be reached from other containers on saits-monitoring_default",
		]);
	});

	it("does not blame the firewall for an exposed port nothing listens on", () => {
		const postgres: InternalResult = {
			network: "netbird_internal",
			container: "netbird-postgres",
			address: "172.22.0.2",
			port: 5432,
			ok: false,
		};
		expect(auditSnapshot(snapshot([postgres]), inventory, [], PROBER)).toEqual(
			[],
		);
	});

	it("reports published ports that differ from the rules", () => {
		const findings = auditSnapshot(
			snapshot(
				[],
				[port(5432, "open"), port(443, "timeout"), port(444, "refused")],
			),
			inventory,
			[rule({ port: "5432" })],
			PROBER,
		);
		expect(findings.map((entry) => entry.kind)).toEqual([
			"published-exposed",
			"published-closed",
		]);
	});
});

describe("bridge accounting rules", () => {
	const rules = [
		rule({ port: "5432", from: "100.64.0.0/10", origin: "auto:db" }),
		rule({ port: "6379", action: "deny", from: "any", origin: "user:r" }),
		rule({
			port: "7000",
			action: "deny",
			from: "any",
			interface: "wt0",
			origin: "user:w",
		}),
	];
	const chain = renderDockerChain(rules).split("\n");

	it("puts a twin on each bridge before every block, with the same match", () => {
		const block = chain.find((line) => line.endsWith('default-deny"'));
		const twins = chain.filter((line) =>
			line.endsWith('default-deny:internal"'),
		);
		expect(twins).toHaveLength(BRIDGE_INTERFACES.length);
		for (const [index, on] of BRIDGE_INTERFACES.entries()) {
			expect(twins[index]).toBe(
				(block as string)
					.replace("-A DOKPLOY-FW ", `-A DOKPLOY-FW -i ${on} `)
					.replace('default-deny"', 'default-deny:internal"'),
			);
			expect(chain.indexOf(twins[index] as string)).toBeLessThan(
				chain.indexOf(block as string),
			);
		}
		expect(
			chain.filter((line) => line.includes('user:r:internal"')),
		).toHaveLength(2);
		// A rule for one interface already says where its traffic came from.
		expect(chain.some((line) => line.includes('user:w:internal"'))).toBe(false);
		// Allows get no twin.
		expect(
			chain.some(
				(line) => line.includes("RETURN") && line.includes(":internal"),
			),
		).toBe(false);
	});

	it("keeps the hash of servers applied before the twins existed", () => {
		const rendered = render(rules);
		const stripped = withoutAccounting(rendered.dockerBlock);
		expect(stripped).not.toContain(":internal");
		expect(rendered.dockerBlock).toContain(":internal");
	});

	it("reads the counters of the twins only", () => {
		const out = `[12:720] -A DOKPLOY-FW -s 100.64.0.0/10 -p tcp -m conntrack --ctorigdstport 5432 -m comment --comment "dokploy:auto:db" -j RETURN
[3:180] -A DOKPLOY-FW -i br-+ -p tcp -m conntrack --ctstate NEW -m conntrack --ctstate DNAT --ctorigdstport 5432 -m comment --comment "dokploy:auto:db:default-deny:internal" -j DROP
[0:0] -A DOKPLOY-FW -i docker0 -p tcp -m conntrack --ctstate NEW -m conntrack --ctstate DNAT --ctorigdstport 5432 -m comment --comment "dokploy:auto:db:default-deny:internal" -j DROP
[40:2400] -A DOKPLOY-FW -p tcp -m conntrack --ctstate NEW -m conntrack --ctstate DNAT --ctorigdstport 5432 -m comment --comment "dokploy:auto:db:default-deny" -j DROP
END`;
		const parsed = parseCounters(out);
		expect(parsed.installed).toBe(true);
		expect(parsed.chainRules).toBe(4);
		expect(parsed.counters).toEqual([
			{ key: "tcp/5432@br-+", port: "5432/tcp", packets: 3 },
			{ key: "tcp/5432@docker0", port: "5432/tcp", packets: 0 },
		]);
		expect(parseCounters("END").installed).toBe(false);
	});

	it("counts only new drops, and all of them after a reload reset the counters", () => {
		const counters = [
			{ key: "tcp/5432@br-+", port: "5432/tcp", packets: 3 },
			{ key: "tcp/8787@br-+", port: "8787/tcp", packets: 10 },
		];
		expect(
			internalDropDelta({ "tcp/5432@br-+": 3, "tcp/8787@br-+": 4 }, counters),
		).toEqual([{ port: "8787/tcp", drops: 6 }]);
		expect(
			internalDropDelta({ "tcp/5432@br-+": 3, "tcp/8787@br-+": 50 }, counters),
		).toEqual([{ port: "8787/tcp", drops: 10 }]);
		expect(
			internalDropDelta({ "tcp/5432@br-+": 3, "tcp/8787@br-+": 10 }, counters),
		).toEqual([]);
	});
});

describe("rolling back after a failed check", () => {
	it("restores the saved ufw files and the previous hash", () => {
		const script = rollbackNowScript("3a07454ce58c3c04");
		expect(script).toContain('cp -a "$DIR/ufw.backup" /etc/ufw');
		expect(script).toContain("ufw reload");
		expect(script).toContain('echo "3a07454ce58c3c04" > "$DIR/applied.hash"');
		expect(script).toContain("ROLLED_BACK");
	});

	it("never writes something that isn't a hash", () => {
		const script = rollbackNowScript('x"; reboot; "');
		expect(script).not.toContain("reboot");
		expect(script).toContain('rm -f "$DIR/applied.hash"');
	});
});
