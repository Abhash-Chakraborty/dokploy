import { execFileSync } from "node:child_process";
import {
	compareDrift,
	computeKept,
	hostRules,
	mergeKept,
	resultStatus,
} from "@dokploy/server/services/abhash/baseline/plan";
import {
	aptUnattended,
	baselineConfirmScript,
	baselineScript,
	discoveryScript,
	fail2banJail,
	inspectBaselineScript,
	parseDiscovery,
	parseInspect,
	parseSteps,
	SSHD_DROPIN,
	SYSCTL_CONTENT,
	sshdDropIn,
} from "@dokploy/server/services/abhash/baseline/scripts";
import { hostCommand } from "@dokploy/server/services/abhash/baseline/service";
import type { CompiledRule } from "@dokploy/server/services/abhash/firewall/compile";
import { keptRules } from "@dokploy/server/services/abhash/firewall/compile";
import {
	guardOwnRule,
	render,
	renderDockerChain,
} from "@dokploy/server/services/abhash/firewall/render";
import { describe, expect, it } from "vitest";

const syntaxOk = (script: string) => {
	execFileSync("sh", ["-n"], { input: script });
	return true;
};

const rule = (overrides: Partial<CompiledRule> = {}): CompiledRule => ({
	chain: "input",
	action: "allow",
	protocol: "tcp",
	port: "22",
	from: "any",
	comment: "SSH",
	origin: "auto:ssh",
	...overrides,
});

const DISCOVERY = `PM=apt
UFW=inactive
UFW_IN=deny
OWN_RULES=2
SSH_PORT=22
SSHD_INCLUDE=yes
PW=0
MESH=100.97.4.2
L tcp 0.0.0.0:22 users:(("sshd",pid=812,fd=3))
L tcp 127.0.0.53%lo:53 users:(("systemd-resolve",pid=1,fd=14))
L tcp 0.0.0.0:8080 users:(("node",pid=4012,fd=21))
L tcp [::]:5432 users:(("docker-proxy",pid=902,fd=4))
L tcp 100.97.4.2:9100 users:(("node_exporter",pid=77,fd=3))
L udp 0.0.0.0:68 users:(("dhclient",pid=5,fd=6))
D web|0.0.0.0:80->80/tcp, :::80->80/tcp
D cache|127.0.0.1:6379->6379/tcp
D game|0.0.0.0:27015-27016->27015-27016/udp
`;

describe("reading a server before the baseline", () => {
	const discovery = parseDiscovery(DISCOVERY);

	it("reads the package manager, ufw, SSH and the mesh address", () => {
		expect(discovery.packageManager).toBe("apt");
		expect(discovery.ufw).toBe("inactive");
		expect(discovery.ownRules).toBe(2);
		expect(discovery.sshPort).toBe(22);
		expect(discovery.sshdInclude).toBe(true);
		expect(discovery.meshIp).toBe("100.97.4.2");
	});

	it("reads listeners with the process behind them", () => {
		expect(discovery.listeners).toContainEqual({
			protocol: "tcp",
			address: "0.0.0.0",
			port: 8080,
			process: "node",
		});
		expect(discovery.listeners.find((l) => l.port === 53)?.address).toBe(
			"127.0.0.53",
		);
	});

	it("reads published ports, ranges included", () => {
		expect(discovery.published.filter((p) => p.port === 80)).toHaveLength(2);
		expect(
			discovery.published
				.filter((p) => p.container === "game")
				.map((p) => p.port),
		).toEqual([27015, 27016]);
	});

	it("never trusts a mesh address that isn't one", () => {
		expect(parseDiscovery("MESH=$(reboot)").meshIp).toBeNull();
	});
});

describe("keeping what works", () => {
	const discovery = parseDiscovery(DISCOVERY);
	const rules = [
		rule({ from: "100.97.0.0/16" }),
		rule({ port: "80", origin: "auto:web" }),
		rule({ port: "443", origin: "auto:web-tls" }),
	];
	const kept = computeKept(discovery, rules, "2026-12-12T00:00:00Z");
	const ports = kept.map(
		(k) => `${k.port}/${k.protocol}/${k.chain}/${k.scope}`,
	);

	it("keeps ports in use that the new rules would close", () => {
		expect(ports).toContain("8080/tcp/input/any");
		expect(ports).toContain("5432/tcp/docker/any");
		expect(ports).toContain("27015/udp/docker/any");
	});

	it("keeps SSH public when the new rule would only allow the mesh", () => {
		expect(ports).toContain("22/tcp/input/any");
	});

	it("keeps a mesh-only listener to the mesh", () => {
		expect(ports).toContain("9100/tcp/input/mesh");
	});

	it("leaves out loopback, client ports and what is already open to all", () => {
		expect(kept.some((k) => k.port === 53)).toBe(false);
		expect(kept.some((k) => k.port === 6379)).toBe(false);
		expect(kept.some((k) => k.port === 68)).toBe(false);
		expect(kept.some((k) => k.port === 80)).toBe(false);
	});

	it("opens nothing that ufw keeps closed today", () => {
		const active = { ...discovery, ufw: "active" as const };
		const found = computeKept(active, rules, "now");
		expect(found.some((k) => k.chain === "input")).toBe(false);
		// Published ports bypass ufw, so they are reachable today either way.
		expect(found.some((k) => k.port === 5432)).toBe(true);
	});

	it("doesn't undo a choice already made", () => {
		const narrowed = kept.map((k) =>
			k.port === 8080 ? { ...k, scope: "mesh" as const } : k,
		);
		const merged = mergeKept(narrowed, kept);
		expect(merged.find((k) => k.port === 8080)?.scope).toBe("mesh");
		expect(merged).toHaveLength(kept.length);
	});
});

describe("rules for kept ports", () => {
	const context = { meshSubnet: "100.97.0.0/16", sshPort: 22 };
	const entry = {
		protocol: "tcp" as const,
		port: 8080,
		chain: "input" as const,
		scope: "any" as const,
		process: "node",
		keptAt: "now",
	};

	it("tags them dokploy:kept", () => {
		const [kept] = keptRules([entry], context);
		expect(kept?.origin).toBe("kept:tcp-8080");
		expect(render([rule(), kept as CompiledRule]).ufw[1]).toContain(
			"comment 'dokploy:kept:tcp-8080'",
		);
	});

	it("rate-limits a kept SSH port", () => {
		expect(keptRules([{ ...entry, port: 22 }], context)[0]?.action).toBe(
			"limit",
		);
	});

	it("narrows to the mesh", () => {
		expect(keptRules([{ ...entry, scope: "mesh" }], context)[0]?.from).toBe(
			"100.97.0.0/16",
		);
	});

	it("closes a host port by leaving it to the default deny", () => {
		expect(keptRules([{ ...entry, scope: "closed" }], context)).toEqual([]);
	});

	it("closes a published port with a deny of its own", () => {
		expect(
			keptRules([{ ...entry, chain: "docker", scope: "closed" }], context)[0]
				?.action,
		).toBe("deny");
	});
});

describe("published ports over IPv6", () => {
	const rules = [
		rule({ chain: "docker", port: "5432", from: "100.97.0.0/16" }),
		rule({ chain: "docker", port: "5432", from: "fd00::/8" }),
	];
	const v6 = renderDockerChain(rules, "ipv6");

	it("only names IPv6 sources in the ip6tables chain", () => {
		expect(v6).not.toContain("100.97.0.0/16");
		expect(v6).toContain("-s fd00::/8");
	});

	it("still closes the port to everyone else", () => {
		expect(v6).toContain("--ctorigdstport 5432 -j DROP");
	});

	it("is written to after6.rules", () => {
		expect(render(rules).dockerBlock6).toContain(
			"-A DOCKER-USER -j DOKPLOY-FW",
		);
	});
});

describe("the baseline script", () => {
	const options = {
		pieces: ["firewall", "ssh", "fail2ban", "updates", "sysctl"] as const,
		rendered: render([rule()]),
		keepPasswords: false,
		sshPort: 22,
		ignore: ["203.0.113.10", "100.97.0.0/16"],
		rebootWindow: null,
		rollbackSeconds: 120,
	};
	const script = baselineScript({ ...options, pieces: [...options.pieces] });

	it("is valid shell, and so are the others", () => {
		expect(syntaxOk(script)).toBe(true);
		expect(syntaxOk(discoveryScript())).toBe(true);
		expect(syntaxOk(baselineConfirmScript())).toBe(true);
		expect(syntaxOk(inspectBaselineScript())).toBe(true);
		expect(
			syntaxOk(hostCommand("alpine:3.20", discoveryScript(), "DOKPLOY_HOST")),
		).toBe(true);
	});

	it("arms the rollback before any piece runs, covering sshd too", () => {
		expect(script.indexOf("echo ARMED")).toBeLessThan(
			script.indexOf("run_piece firewall"),
		);
		expect(script).toContain(`rm -f ${SSHD_DROPIN}`);
		expect(script).toContain("ip6tables-restore");
	});

	it("runs each piece on its own", () => {
		for (const piece of options.pieces) {
			expect(script).toContain(`run_piece ${piece}`);
		}
	});

	it("installs ufw when it is missing and says when it can't", () => {
		expect(script).toContain("install_pkg ufw");
		expect(script).toContain("ufw isn't available");
	});

	it("validates sshd before reloading and removes a drop-in it rejects", () => {
		const check = script.indexOf('"$SSHD" -t');
		expect(check).toBeGreaterThan(0);
		expect(check).toBeLessThan(script.indexOf("svc reload ssh sshd"));
	});

	it("never touches ip_forward", () => {
		expect(SYSCTL_CONTENT).not.toContain("ip_forward");
		expect(script).not.toContain("ip_forward");
	});

	it("leaves out pieces that are switched off", () => {
		const only = baselineScript({ ...options, pieces: ["sysctl"] });
		expect(only).not.toContain("run_piece ssh");
		expect(only).toContain("run_piece sysctl");
		expect(syntaxOk(only)).toBe(true);
	});

	it("keeps the owner's own ufw rules", () => {
		expect(script).not.toContain("ufw --force reset");
		expect(script).toContain(`grep "comment 'dokploy:"`);
	});
});

describe("SSH settings", () => {
	it("turns off passwords unless someone used one lately", () => {
		expect(sshdDropIn(false)).toContain("PasswordAuthentication no");
		expect(sshdDropIn(false)).toContain("PermitRootLogin prohibit-password");
		expect(sshdDropIn(true)).not.toContain("PasswordAuthentication");
		expect(sshdDropIn(true)).not.toContain("MaxAuthTries");
		expect(sshdDropIn(true)).toContain("LoginGraceTime 30");
	});

	it("never bans Dokploy, and drops anything that isn't an address", () => {
		const jail = fail2banJail(22, ["203.0.113.10", "$(id)", "100.97.0.0/16"]);
		expect(jail).toContain("203.0.113.10");
		expect(jail).toContain("100.97.0.0/16");
		expect(jail).not.toContain("$(id)");
	});

	it("reboots only inside a valid window", () => {
		expect(aptUnattended(null)).toContain('Automatic-Reboot "false"');
		expect(aptUnattended("04:00")).toContain('Automatic-Reboot-Time "04:00"');
		expect(aptUnattended("4am; rm")).toContain('Automatic-Reboot "false"');
	});
});

describe("results and drift", () => {
	it("reads one step per piece", () => {
		const steps = parseSteps(
			"ARMED\nSTEP firewall applied 3 ufw rules\nSTEP ssh failed sshd -t said no\nSTEP bogus applied\nDONE",
		);
		expect(steps).toEqual([
			{ piece: "firewall", status: "applied", detail: "3 ufw rules" },
			{ piece: "ssh", status: "failed", detail: "sshd -t said no" },
		]);
		expect(resultStatus(steps, false)).toBe("partial");
		expect(resultStatus(steps, true)).toBe("failed");
	});

	it("reports what changed by hand", () => {
		const expected = {
			firewallHash: "abc",
			sshd: "s1",
			sysctl: "k1",
			fail2ban: true,
			updates: true,
		};
		const live = parseInspect(
			"FW_HASH=abc\nUFW=inactive\nSSHD=none\nSYSCTL=k1\nF2B=active\nUPDATES=on",
		);
		expect(compareDrift(live, expected).map((c) => c.piece)).toEqual([
			"firewall",
			"ssh",
		]);
		expect(
			compareDrift({ ...live, UFW: "active", SSHD: "s1" }, expected),
		).toEqual([]);
	});
});

describe("the host", () => {
	it("opens Swarm only to the servers Dokploy manages", () => {
		const rules = hostRules({
			sshPort: 22,
			meshSubnet: null,
			swarmPeers: ["203.0.113.5"],
		});
		expect(rules.filter((r) => r.port === "2377").map((r) => r.from)).toEqual([
			"203.0.113.5",
		]);
		expect(rules.find((r) => r.port === "22")?.action).toBe("limit");
	});

	it("runs in the host's network so iptables and sysctl change the host", () => {
		const command = hostCommand("alpine:3.20", "true", "DOKPLOY_HOST");
		expect(command).toContain("--network=host");
		expect(command).toContain("--pid=host");
		expect(command).toContain("nsenter -t 1");
	});
});

describe("guardOwnRule", () => {
	const own = (lines: string) =>
		`d=$(mktemp -d); printf '%s\\n' ${lines} > "$d/own.rules"; DIR=$d; ufw() { echo added; };`;
	const run = (setup: string, line: string) =>
		execFileSync("sh", ["-c", `${setup} ${guardOwnRule(line)}`], {
			encoding: "utf8",
		}).trim();
	const ssh =
		"ufw limit from any to any port 22 proto tcp comment 'dokploy:auto:ssh'";
	it("keeps the owner's rule for the same port from anywhere", () => {
		expect(run(own(`'ufw allow 22/tcp'`), ssh)).toBe(
			"kept the owner's rule for 22/tcp",
		);
		expect(run(own(`'ufw allow 22'`), ssh)).toBe(
			"kept the owner's rule for 22/tcp",
		);
	});
	it("adds Dokploy's rule when the owner's is for another source or port", () => {
		expect(
			run(
				own(
					`'ufw allow from 10.0.0.0/8 to any port 22 proto tcp' 'ufw allow 2222/tcp'`,
				),
				ssh,
			),
		).toBe("added");
	});
	it("matches a source-restricted rule only for the same source", () => {
		const mesh =
			"ufw allow from 100.64.0.0/10 to any port 22 proto tcp comment 'dokploy:auto:ssh'";
		expect(
			run(own(`'ufw allow from 100.64.0.0/10 to any port 22 proto tcp'`), mesh),
		).toBe("kept the owner's rule for 22/tcp");
	});
});
