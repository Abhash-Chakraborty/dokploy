import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { isInterfaceName } from "../mesh/interfaces";
import { assertSource } from "./cidr";
import type { CompiledRule } from "./compile";

export const MANAGED_CHAIN = "DOKPLOY-FW";

/**
 * Blocks only apply to connections Docker NATed to a published port. Without
 * this, a closed port also cut container-to-container traffic on the same
 * port inside a bridge network (FORWARD sees that too), for example a CI
 * runner reaching the Actions cache server on :3000. Docker DNATs every
 * published port, so traffic from outside is still matched.
 */
const PUBLISHED = " -m conntrack --ctstate DNAT";
const BEGIN = "# BEGIN DOKPLOY FIREWALL";
const END = "# END DOKPLOY FIREWALL";

/** Docker's bridge interfaces: user networks (br-*) and the default one. */
export const BRIDGE_INTERFACES = ["br-+", "docker0"] as const;
/** Ends the comment of an accounting twin; see accountingTwins. */
export const INTERNAL_SUFFIX = ":internal";

/**
 * A block rule's twin for traffic that came in on a Docker bridge, put just
 * before it. It drops exactly what the block would, so the firewall behaves
 * the same; its own packet counter is what the hourly internal check reads to
 * spot containers on this server being blocked from each other. Rules for one
 * interface already say where their traffic came from and get no twin.
 */
const accountingTwins = (line: string) =>
	BRIDGE_INTERFACES.map((on) =>
		line
			.replace(`-A ${MANAGED_CHAIN} `, `-A ${MANAGED_CHAIN} -i ${on} `)
			.replace(/"$/, `${INTERNAL_SUFFIX}"`),
	);

/** The twins carry no decision of their own, so they stay out of the hash. */
export const withoutAccounting = (block: string) =>
	block
		.split("\n")
		.filter((line) => !line.includes(`${INTERNAL_SUFFIX}"`))
		.join("\n");

const ufwAction = (action: CompiledRule["action"]) =>
	action === "reject" ? "reject" : action;

// Everything below is written into a script that runs as root. The router
// validates these too; this is the last place a bad value could be stopped.
const assertPort = (port: string) => {
	if (!/^\d{1,5}(:\d{1,5})?$/.test(port)) {
		throw new Error(`Refusing to render a firewall rule for port "${port}"`);
	}
	return port;
};
const assertOrigin = (origin: string) => {
	if (!/^[A-Za-z0-9:._-]+$/.test(origin)) {
		throw new Error(`Refusing to render a firewall rule tagged "${origin}"`);
	}
	return origin;
};

const assertInterface = (name: string) => {
	if (!isInterfaceName(name)) {
		throw new Error(
			`Refusing to render a firewall rule on interface "${name}"`,
		);
	}
	return name;
};

/**
 * One ufw command per input rule, tagged so Dokploy's rules are its own. A
 * rule for one interface reads `ufw allow in on wt0 from …`, the order ufw's
 * own syntax gives: allow|deny|reject|limit [in [on INTERFACE]] … [from …].
 * A rule without one is written exactly as before.
 */
export const renderUfwRules = (rules: CompiledRule[]) =>
	rules
		.filter((rule) => rule.chain === "input")
		.map((rule) => {
			const on = rule.interface
				? ` in on ${assertInterface(rule.interface)}`
				: "";
			// --force is only valid for enable/reset/delete, not for a rule.
			return `ufw ${ufwAction(rule.action)}${on} from ${assertSource(rule.from)} to any port ${assertPort(rule.port)} proto ${rule.protocol} comment 'dokploy:${assertOrigin(rule.origin)}'`;
		});

/**
 * Docker publishes ports by writing its own iptables rules, which never
 * pass through ufw's INPUT chain. These go in a chain called from
 * DOCKER-USER and match the port the client originally asked for, which is
 * the only thing left after Docker's DNAT.
 *
 * ufw loads after.rules at boot, before Docker has created DOCKER-USER, so the
 * block declares that chain itself; otherwise iptables-restore fails ("No
 * chain/target/match") and ufw does not start at all. Declaring it also means
 * every ufw reload starts DOCKER-USER empty, so the hook is appended (-A)
 * exactly once rather than inserted (-I) again on each reload.
 */
export const renderDockerChain = (
	rules: CompiledRule[],
	family: "ipv4" | "ipv6" = "ipv4",
) => {
	const lines = [
		"*filter",
		`:${MANAGED_CHAIN} - [0:0]`,
		":DOCKER-USER - [0:0]",
		`-F ${MANAGED_CHAIN}`,
	];
	// Blocks only match new connections. Replies to a connection a container
	// opened to some other host carry that host's port as the original
	// destination port, and must never be dropped by a rule meant for this one.
	// A port that anything is allowed to reach is closed to everyone else,
	// but only after every rule for it has had its say: closing it straight
	// after the first allow would stop a second allowed source ever matching.
	const closed = new Map<string, string>();
	for (const rule of rules.filter(
		(candidate) => candidate.chain === "docker",
	)) {
		const target =
			rule.action === "deny"
				? "DROP"
				: rule.action === "reject"
					? "REJECT"
					: "RETURN";
		const source = assertSource(rule.from);
		const port = assertPort(rule.port);
		// ip6tables refuses an IPv4 source and the reverse. A rule for the
		// other family still closes its port here, so an allow that only
		// names IPv4 addresses never leaves the port open over IPv6.
		const otherFamily =
			source !== "any" &&
			isIP(source.split("/")[0] ?? "") !== (family === "ipv4" ? 4 : 6);
		if (!otherFamily) {
			// DOCKER-USER is called from FORWARD, where -i is the interface
			// the packet came in on, as in Docker's own DOCKER-USER examples.
			const on = rule.interface ? ` -i ${assertInterface(rule.interface)}` : "";
			const from = source === "any" ? "" : ` -s ${source}`;
			const line = `-A ${MANAGED_CHAIN}${on}${from} -p ${rule.protocol} -m conntrack${target === "RETURN" ? "" : ` --ctstate NEW${PUBLISHED}`} --ctorigdstport ${port} -j ${target} -m comment --comment "dokploy:${assertOrigin(rule.origin)}"`;
			if (target !== "RETURN" && !rule.interface) {
				lines.push(...accountingTwins(line));
			}
			lines.push(line);
		}
		if (target === "RETURN" && !closed.has(`${rule.protocol}:${port}`)) {
			closed.set(
				`${rule.protocol}:${port}`,
				`-A ${MANAGED_CHAIN} -p ${rule.protocol} -m conntrack --ctstate NEW${PUBLISHED} --ctorigdstport ${port} -j DROP -m comment --comment "dokploy:${assertOrigin(rule.origin)}:default-deny"`,
			);
		}
	}
	for (const line of closed.values()) {
		lines.push(...accountingTwins(line), line);
	}
	lines.push(`-A ${MANAGED_CHAIN} -j RETURN`);
	lines.push(`-A DOCKER-USER -j ${MANAGED_CHAIN}`);
	lines.push("COMMIT");
	return lines.join("\n");
};

export type RenderedFirewall = {
	ufw: string[];
	dockerBlock: string;
	/** The same chain for ip6tables, so Docker cannot be reached around it over IPv6. */
	dockerBlock6: string;
	hash: string;
};

export const render = (rules: CompiledRule[]): RenderedFirewall => {
	const ufw = renderUfwRules(rules);
	const dockerBlock = [BEGIN, renderDockerChain(rules), END].join("\n");
	const dockerBlock6 = [BEGIN, renderDockerChain(rules, "ipv6"), END].join(
		"\n",
	);
	return {
		ufw,
		dockerBlock,
		dockerBlock6,
		// The IPv6 block follows from the same rules, so it stays out of the
		// hash and servers applied before it existed don't read as drifted.
		hash: createHash("sha256")
			.update(
				JSON.stringify({ ufw, dockerBlock: withoutAccounting(dockerBlock) }),
			)
			.digest("hex")
			.slice(0, 16),
	};
};

export const RULES_DIR = "/etc/dokploy/abhash/firewall";

/**
 * Puts ufw and iptables back exactly as they were. A reload never turns ufw
 * off, so when it was off before (or just installed), restoring its files
 * and reloading left it on with deny-incoming: a lockout after a rollback.
 * ufw goes back to its old on/off state first, then the saved iptables
 * state is restored over whatever ufw rebuilt.
 */
export const UFW_RESTORE = (dir: string) => `if [ -d "${dir}/ufw.backup" ]; then
	rm -rf /etc/ufw && cp -a "${dir}/ufw.backup" /etc/ufw
fi
if command -v ufw >/dev/null 2>&1; then
	if [ "$(cat "${dir}/ufw.was" 2>/dev/null)" = active ]; then
		ufw reload >/dev/null 2>&1 || true
	else
		ufw --force disable >/dev/null 2>&1 || true
	fi
fi
iptables-restore < "${dir}/iptables.backup" 2>/dev/null || true
if [ -s "${dir}/ip6tables.backup" ]; then ip6tables-restore < "${dir}/ip6tables.backup" 2>/dev/null || true; fi`;

const afterRules = (
	file: string,
	block: string,
	marker: string,
) => `AFTER=${file}
if [ -f "$AFTER" ]; then
	sed -i '/${BEGIN}/,/${END}/d' "$AFTER"
	NEXT="$AFTER.dokploy-next"
	cat > "$NEXT" <<'${marker}'
${block}
${marker}
	cat "$AFTER" >> "$NEXT"
	cat "$NEXT" > "$AFTER"
	rm -f "$NEXT"
fi`;

/**
 * Replaces Dokploy's own ufw rules and the published-port chains. Only the
 * rules Dokploy tagged as its own are touched: whatever else is configured on
 * the server was put there on purpose and is none of this script's business.
 * Published container ports never reach ufw's chains, so they get a chain of
 * their own in after.rules, and in after6.rules when the server has IPv6.
 * The block declares DOCKER-USER, and a declaration empties the chain, so it
 * goes at the top of the file: appended at the end it wiped any DOCKER-USER
 * rules other tools had written earlier in it.
 */
const regexEscape = (value: string) =>
	value.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/**
 * ufw merges a rule into an existing one with the same source, port and
 * protocol, so adding Dokploy's would quietly take over the owner's rule
 * (and remove it with Dokploy's later). Where the owner already has a rule
 * for the same source, port and protocol, theirs stays and Dokploy's is
 * left out.
 */
export const guardOwnRule = (line: string) => {
	const match =
		/^ufw [a-z]+ (?:in on (\S+) )?from (\S+) to any port (\S+) proto (\S+) comment /.exec(
			line,
		);
	if (!match) return line;
	const [, on, from, port, proto] = match as unknown as [
		string,
		string | undefined,
		string,
		string,
		string,
	];
	const p = regexEscape(port);
	// ufw only merges rules that match in full, interface included, so an
	// interface rule only collides with the owner's rule on that interface.
	const pattern = on
		? `^ufw [a-z]+ in on ${regexEscape(on)} ${from === "any" ? "(from any )?" : `from ${regexEscape(from)} `}to any port ${p}( proto ${proto})?( |$)`
		: from === "any"
			? `^ufw [a-z]+ (in )?((${p}/${proto}|${p})( |$)|(from any )?to any port ${p}( proto ${proto})?( |$))`
			: `^ufw [a-z]+ (in )?from ${regexEscape(from)} to any port ${p}( proto ${proto})?( |$)`;
	return `if grep -Eq '${pattern}' "$DIR/own.rules"; then echo "kept the owner's rule for ${port}/${proto}"; else ${line}; fi`;
};

export const rulesSection = (
	rendered: RenderedFirewall,
	defaultIncoming: "deny" | "allow",
) => `ufw show added 2>/dev/null | grep "^ufw " | grep -v "comment 'dokploy:" > "$DIR/own.rules" || true
ufw show added 2>/dev/null | grep "comment 'dokploy:" | sed 's/^ufw /ufw --force delete /' > "$DIR/owned.delete" || true
if [ -s "$DIR/owned.delete" ]; then sh "$DIR/owned.delete" >/dev/null; fi
ufw default ${defaultIncoming} incoming >/dev/null
ufw default allow outgoing >/dev/null
${rendered.ufw.map(guardOwnRule).join("\n")}
ufw --force enable >/dev/null
${afterRules("/etc/ufw/after.rules", rendered.dockerBlock, "DOCKERBLOCK")}
${afterRules("/etc/ufw/after6.rules", rendered.dockerBlock6, "DOCKERBLOCK6")}
ufw reload >/dev/null 2>&1 || true`;

/**
 * The script that applies a ruleset. It snapshots first, arms a rollback
 * that fires unless Dokploy confirms, and only then changes anything — so a
 * mistake restores itself in two minutes instead of locking you out.
 */
export const applyScript = (
	rendered: RenderedFirewall,
	options: { rollbackSeconds: number; defaultIncoming: "deny" | "allow" },
) => `set -eu
DIR=${RULES_DIR}
mkdir -p "$DIR"

# 1. Snapshot, so the rollback has something to restore.
iptables-save > "$DIR/iptables.backup"
ip6tables-save > "$DIR/ip6tables.backup" 2>/dev/null || true
rm -rf "$DIR/ufw.backup"
echo inactive > "$DIR/ufw.was"
if command -v ufw >/dev/null 2>&1; then
	cp -a /etc/ufw "$DIR/ufw.backup" 2>/dev/null || true
	ufw status verbose > "$DIR/ufw.before" 2>/dev/null || true
	if ufw status 2>/dev/null | grep -q "Status: active"; then echo active > "$DIR/ufw.was"; fi
fi

cat > "$DIR/rollback.sh" <<'ROLLBACK'
#!/bin/sh
set -eu
DIR=${RULES_DIR}
[ -f "$DIR/confirmed" ] && exit 0
${UFW_RESTORE("$DIR")}
echo "dokploy firewall rolled back at $(date -Is)" >> "$DIR/rollback.log"
ROLLBACK
chmod +x "$DIR/rollback.sh"
rm -f "$DIR/confirmed"

# 2. Arm the rollback. systemd-run when there is systemd, a background
#    sleep otherwise, so this works on a plain container too.
if command -v systemd-run >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
	systemd-run --unit=dokploy-firewall-rollback --on-active=${options.rollbackSeconds} "$DIR/rollback.sh" >/dev/null 2>&1
	echo systemd > "$DIR/rollback.mode"
else
	nohup sh -c 'sleep ${options.rollbackSeconds}; ${RULES_DIR}/rollback.sh' >/dev/null 2>&1 &
	echo $! > "$DIR/rollback.pid"
	echo nohup > "$DIR/rollback.mode"
fi

${rulesSection(rendered, options.defaultIncoming)}
echo "${rendered.hash}" > "$DIR/applied.hash"
echo "APPLIED ${rendered.hash}"
`;

/** Run over a fresh connection: cancels the rollback that was armed. */
export const confirmScript = () => `set -eu
DIR=${RULES_DIR}
touch "$DIR/confirmed"
if [ -f "$DIR/rollback.pid" ]; then
	kill "$(cat "$DIR/rollback.pid")" 2>/dev/null || true
	rm -f "$DIR/rollback.pid"
fi
systemctl stop dokploy-firewall-rollback.timer 2>/dev/null || true
systemctl stop dokploy-firewall-rollback.service 2>/dev/null || true
echo CONFIRMED
`;

/**
 * Puts back the rules from before the last apply, after it was confirmed
 * but broke something. When ufw was on before, its saved files and a reload
 * restore the old DOKPLOY-FW chain without touching Docker's own NAT rules,
 * which a full iptables-restore of the older snapshot could lose for any
 * container started since. Otherwise it falls back to the full restore.
 */
export const rollbackNowScript = (previousHash: string | null) => {
	const hash =
		previousHash && /^[a-f0-9]{8,64}$/.test(previousHash) ? previousHash : null;
	return `set -eu
DIR=${RULES_DIR}
[ -f "$DIR/iptables.backup" ] || { echo "NO_BACKUP"; exit 1; }
if [ "$(cat "$DIR/ufw.was" 2>/dev/null)" = active ] && [ -d "$DIR/ufw.backup" ] && command -v ufw >/dev/null 2>&1; then
	rm -rf /etc/ufw && cp -a "$DIR/ufw.backup" /etc/ufw
	ufw reload >/dev/null
else
${UFW_RESTORE("$DIR")
	.split("\n")
	.map((line) => `\t${line}`)
	.join("\n")}
fi
${hash ? `echo "${hash}" > "$DIR/applied.hash"` : 'rm -f "$DIR/applied.hash"'}
echo "dokploy firewall rolled back after a failed reachability check at $(date -Is)" >> "$DIR/rollback.log"
echo ROLLED_BACK
`;
};

/** What is actually in place, for the drift check. */
export const inspectScript = () => `set -eu
DIR=${RULES_DIR}
echo "HASH=$(cat "$DIR/applied.hash" 2>/dev/null || echo none)"
echo "UFW=$(ufw status 2>/dev/null | head -1 | awk '{print $2}' || echo missing)"
echo "RULES=$(ufw status 2>/dev/null | grep -c 'dokploy:' || true)"
echo "CHAIN=$(iptables -S ${MANAGED_CHAIN} 2>/dev/null | wc -l)"
`;
