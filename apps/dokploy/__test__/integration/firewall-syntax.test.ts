import { spawnSync } from "node:child_process";
import {
	buildRules,
	type CompileContext,
	type CompileState,
	resolveRuleSource,
} from "@dokploy/server/services/abhash/firewall/compile";
import { render } from "@dokploy/server/services/abhash/firewall/render";
import { describe, expect, it } from "vitest";

/**
 * Feeds the rendered rules to the real tools without changing anything:
 * `iptables-restore --test` only parses and builds the ruleset, and
 * `ufw --dry-run` only prints what it would do. Both need root, so this
 * runs where FIREWALL_SYNTAX_CHECK=1 says passwordless sudo is there (the
 * CI runner) and is skipped everywhere else.
 */
const enabled = process.env.FIREWALL_SYNTAX_CHECK === "1";
const check = enabled ? describe : describe.skip;

const sudo = (args: string[], input?: string) =>
	spawnSync("sudo", ["-n", ...args], { input, encoding: "utf8" });

const state: CompileState = {
	disabledAutoRules: [],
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
	],
	swarmActive: true,
	serverType: "deploy",
	databases: [
		{ port: 5432, name: "shop-db" },
		{ port: 3306, name: "public-db" },
	],
	meshKinds: ["netbird", "tailscale"],
	userRules: [],
};

const contexts: Record<string, CompileContext> = {
	"one network": {
		serverId: "s1",
		organizationId: "o1",
		sshPort: 22,
		meshSubnet: "100.64.0.0/10",
		meshSubnets: ["100.64.0.0/10"],
		controlAddress: "100.64.0.0/10",
	},
	"two networks": {
		serverId: "s1",
		organizationId: "o1",
		sshPort: 2202,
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
	},
};

const renderFor = async (context: CompileContext) => {
	const userRules: CompileState["userRules"] = [
		{
			id: "deny-one",
			chain: "input",
			action: "deny",
			protocol: "tcp",
			port: "22",
			comment: "",
			from: await resolveRuleSource(
				{ kind: "cidr", value: "10.88.9.9" },
				context,
			),
		},
		{
			id: "limit-mesh",
			chain: "input",
			action: "limit",
			protocol: "tcp",
			port: "8000:8010",
			comment: "",
			from: await resolveRuleSource({ kind: "mesh" }, context),
		},
		{
			id: "nb-only",
			chain: "docker",
			action: "allow",
			protocol: "udp",
			port: "5353",
			comment: "",
			from: await resolveRuleSource(
				{ kind: "mesh", providerId: "nb" },
				context,
			),
		},
		{
			id: "reject-v6",
			chain: "docker",
			action: "reject",
			protocol: "tcp",
			port: "8080",
			comment: "",
			from: await resolveRuleSource(
				{ kind: "cidr", value: "2001:db8::/32" },
				context,
			),
		},
	];
	return render(buildRules(context, { ...state, userRules }));
};

check("the rendered firewall against the real tools", () => {
	for (const [name, context] of Object.entries(contexts)) {
		it(`iptables-restore accepts the published-port chain (${name})`, async () => {
			const rendered = await renderFor(context);
			if (name === "two networks") {
				expect(rendered.dockerBlock).toContain("-i wt0 -s 10.88.0.0/16");
			}
			for (const [tool, block] of [
				["iptables-restore", rendered.dockerBlock],
				["ip6tables-restore", rendered.dockerBlock6],
			] as const) {
				const result = sudo([tool, "--test", "--noflush"], `${block}\n`);
				expect(result.stderr, `${tool}\n${block}`).toBe("");
				expect(result.status, tool).toBe(0);
			}
		});

		it(`ufw accepts every rule (${name})`, async () => {
			const rendered = await renderFor(context);
			if (name === "two networks") {
				expect(
					rendered.ufw.some((line) => line.includes(" in on tailscale0 ")),
				).toBe(true);
			}
			for (const line of rendered.ufw) {
				// Split the way sh does for these lines: words, and one quoted
				// comment at the end.
				const [head, comment] = line.split(" comment '");
				const args = [
					"ufw",
					"--dry-run",
					...(head as string).replace(/^ufw /, "").split(" "),
					"comment",
					(comment as string).replace(/'$/, ""),
				];
				const result = sudo(args);
				// ufw reports a rule it can't parse as "ERROR: ..." and exits 1. The
				// dry run prints the rules it would write, which include its own
				// logging rules ("--ctstate INVALID"), so only that prefix counts.
				expect(`${result.stdout}${result.stderr}`, line).not.toMatch(
					/^ERROR:/m,
				);
				expect(result.status, line).toBe(0);
				expect(result.stdout, line).toContain("### tuple ###");
			}
		});
	}
});
