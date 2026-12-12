import { createHash } from "node:crypto";
import type {
	BaselinePiece,
	BaselineStep,
	BaselineStepStatus,
} from "../../../db/schema";
import { isCidr } from "../firewall/cidr";
import {
	type RenderedFirewall,
	RULES_DIR,
	rulesSection,
	UFW_RESTORE,
} from "../firewall/render";

export const BASELINE_DIR = "/etc/dokploy/abhash/baseline";
export const SSHD_DROPIN = "/etc/ssh/sshd_config.d/10-dokploy-baseline.conf";
export const SYSCTL_FILE = "/etc/sysctl.d/90-dokploy-baseline.conf";
export const FAIL2BAN_JAIL = "/etc/fail2ban/jail.d/dokploy-sshd.local";
export const APT_PERIODIC = "/etc/apt/apt.conf.d/20auto-upgrades";
export const APT_UNATTENDED =
	"/etc/apt/apt.conf.d/52dokploy-unattended-upgrades";

export const PIECES: BaselinePiece[] = [
	"firewall",
	"ssh",
	"fail2ban",
	"updates",
	"sysctl",
];

export const sha256 = (content: string) =>
	createHash("sha256").update(content).digest("hex");

/** A file written by a quoted heredoc, so nothing in it is expanded. */
const writeFile = (path: string, content: string, marker: string) =>
	`cat > "${path}" <<'${marker}'\n${content.replace(/\n$/, "")}\n${marker}`;

const PM_DETECT = `if command -v apt-get >/dev/null 2>&1; then PM=apt
elif command -v dnf >/dev/null 2>&1; then PM=dnf
elif command -v yum >/dev/null 2>&1; then PM=yum
elif command -v apk >/dev/null 2>&1; then PM=apk
else PM=none; fi`;

/** Installs a package with whatever the server has; quiet, and never prompts. */
const INSTALL = `install_pkg() {
	case "$PM" in
	apt) DEBIAN_FRONTEND=noninteractive apt-get install -y -q -o DPkg::Lock::Timeout=120 "$@" >/dev/null 2>&1 || { apt-get update -q >/dev/null 2>&1 && DEBIAN_FRONTEND=noninteractive apt-get install -y -q -o DPkg::Lock::Timeout=120 "$@" >/dev/null 2>&1; } ;;
	dnf) dnf install -y -q "$@" >/dev/null 2>&1 || { dnf install -y -q epel-release >/dev/null 2>&1 && dnf install -y -q "$@" >/dev/null 2>&1; } ;;
	yum) yum install -y -q "$@" >/dev/null 2>&1 || { yum install -y -q epel-release >/dev/null 2>&1 && yum install -y -q "$@" >/dev/null 2>&1; } ;;
	apk) apk add -q "$@" >/dev/null 2>&1 ;;
	*) return 1 ;;
	esac
}`;

/**
 * Restarts or reloads a service. Inside the host helper without nsenter there
 * is no systemd to talk to, so it falls back to a signal.
 */
const SERVICE = `svc() {
	action=$1; shift
	if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
		for unit in "$@"; do systemctl "$action" "$unit" >/dev/null 2>&1 && return 0; done
	fi
	for unit in "$@"; do
		if command -v rc-service >/dev/null 2>&1; then rc-service "$unit" "$action" >/dev/null 2>&1 && return 0; fi
		if command -v service >/dev/null 2>&1; then service "$unit" "$action" >/dev/null 2>&1 && return 0; fi
	done
	return 1
}`;

/**
 * What a server looks like before anything changes: what is listening, what
 * Docker publishes, how ufw is set and whether people sign in with passwords.
 */
export const discoveryScript = () => `set -u
${PM_DETECT}
echo "PM=$PM"
if command -v ufw >/dev/null 2>&1; then
	echo "UFW=$(ufw status 2>/dev/null | head -1 | awk '{print $2}')"
	echo "UFW_IN=$(ufw status verbose 2>/dev/null | sed -n 's/^Default: \\([a-z]*\\) (incoming).*/\\1/p')"
	echo "OWN_RULES=$(ufw show added 2>/dev/null | grep '^ufw ' | grep -vc "comment 'dokploy:" || true)"
else
	echo "UFW=missing"
fi
if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet firewalld 2>/dev/null; then echo "FIREWALLD=active"; fi
SSHD=$(command -v sshd 2>/dev/null || echo /usr/sbin/sshd)
echo "SSH_PORT=$("$SSHD" -T 2>/dev/null | awk '$1=="port"{print $2; exit}')"
if grep -Eqi '^[[:space:]]*Include[[:space:]].*sshd_config\\.d' /etc/ssh/sshd_config 2>/dev/null; then echo "SSHD_INCLUDE=yes"; else echo "SSHD_INCLUDE=no"; fi
echo "PW=$( { journalctl -u ssh -u sshd --since '30 days ago' --no-pager -q 2>/dev/null; cat /var/log/auth.log /var/log/auth.log.1 /var/log/secure /var/log/secure-* 2>/dev/null; } | grep -c 'Accepted \\(password\\|keyboard-interactive\\)' || true)"
echo "MESH=$(ip -o -4 addr show 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | grep -E '^100\\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\\.' | head -1)"
if command -v ss >/dev/null 2>&1; then
ss -tlnpH 2>/dev/null | awk '{print "L tcp " $4 " " $6}'
ss -ulnpH 2>/dev/null | awk '{print "L udp " $4 " " $6}'
else
netstat -tlnp 2>/dev/null | awk '$1 ~ /^tcp/ && $6 == "LISTEN" {split($7, p, "/"); print "L tcp " $4 " users:((\\"" p[2] "\\""}'
netstat -ulnp 2>/dev/null | awk '$1 ~ /^udp/ {split($6, p, "/"); print "L udp " $4 " users:((\\"" p[2] "\\""}'
fi
docker ps --format '{{.Names}}|{{.Ports}}' 2>/dev/null | sed 's/^/D /'
true
`;

export type Listener = {
	protocol: "tcp" | "udp";
	address: string;
	port: number;
	process: string;
};

export type Discovery = {
	packageManager: "apt" | "dnf" | "yum" | "apk" | "none";
	ufw: "active" | "inactive" | "missing";
	ufwDefaultIncoming: string;
	ownRules: number;
	firewalld: boolean;
	sshPort: number | null;
	sshdInclude: boolean;
	passwordLogins: number;
	meshIp: string | null;
	listeners: Listener[];
	published: {
		protocol: "tcp" | "udp";
		address: string;
		port: number;
		container: string;
	}[];
};

const splitAddress = (value: string) => {
	const colon = value.lastIndexOf(":");
	if (colon < 0) return null;
	const port = Number(value.slice(colon + 1));
	if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
	const address = value
		.slice(0, colon)
		.replace(/^\[|\]$/g, "")
		.replace(/%.*$/, "");
	return { address, port };
};

export const parseDiscovery = (stdout: string): Discovery => {
	const value = (key: string) =>
		stdout.match(new RegExp(`^${key}=(.*)$`, "m"))?.[1]?.trim() ?? "";
	const pm = value("PM");
	const ufw = value("UFW");
	const listeners: Listener[] = [];
	const published: Discovery["published"] = [];
	for (const line of stdout.split("\n")) {
		const listen = line.match(/^L (tcp|udp) (\S+)(?: (.*))?$/);
		if (listen) {
			const parsed = splitAddress(listen[2] ?? "");
			if (!parsed) continue;
			listeners.push({
				protocol: listen[1] as "tcp" | "udp",
				...parsed,
				process: listen[3]?.match(/\(\("([^"]+)"/)?.[1] ?? "",
			});
			continue;
		}
		const docker = line.match(/^D ([^|]*)\|(.*)$/);
		if (docker) {
			for (const mapping of (docker[2] ?? "").split(",")) {
				const match = mapping
					.trim()
					.match(/^(.*):(\d+)(?:-(\d+))?->\d+(?:-\d+)?\/(tcp|udp)$/);
				if (!match) continue;
				const first = Number(match[2]);
				const last = Number(match[3] ?? match[2]);
				for (let port = first; port <= last && port - first < 64; port++) {
					published.push({
						protocol: match[4] as "tcp" | "udp",
						address: (match[1] ?? "").replace(/^\[|\]$/g, ""),
						port,
						container: docker[1] ?? "",
					});
				}
			}
		}
	}
	const sshPort = Number(value("SSH_PORT"));
	const meshIp = value("MESH");
	return {
		packageManager: (["apt", "dnf", "yum", "apk"].includes(pm)
			? pm
			: "none") as Discovery["packageManager"],
		ufw:
			ufw === "active" ? "active" : ufw === "missing" ? "missing" : "inactive",
		ufwDefaultIncoming: value("UFW_IN") || "deny",
		ownRules: Number(value("OWN_RULES")) || 0,
		firewalld: value("FIREWALLD") === "active",
		sshPort: Number.isInteger(sshPort) && sshPort > 0 ? sshPort : null,
		sshdInclude: value("SSHD_INCLUDE") === "yes",
		passwordLogins: Number(value("PW")) || 0,
		meshIp: meshIp && isCidr(meshIp) ? meshIp : null,
		listeners,
		published,
	};
};

export const SSHD_KEYS_ONLY = [
	"PasswordAuthentication no",
	"KbdInteractiveAuthentication no",
	"PermitRootLogin prohibit-password",
];

/**
 * sshd takes the first value it reads for a setting, and the distributions
 * include sshd_config.d at the top of sshd_config, so a drop-in sorted early
 * wins over both the main file and cloud images' own drop-ins.
 */
export const sshdDropIn = (keepPasswords: boolean) =>
	[
		"# Written by Dokploy's security baseline. Remove this file to undo it.",
		...(keepPasswords ? [] : SSHD_KEYS_ONLY),
		// No MaxAuthTries: an agent holding several keys (1Password and the
		// like) offers them one by one, and a low limit locks its owner out.
		// Repeated failures are handled by fail2ban or ufw limit instead.
		"LoginGraceTime 30",
	].join("\n") + "\n";

/**
 * rp_filter is loose (2), not strict: a server on a mesh or with Docker
 * networks can answer from another interface than the one a packet came in
 * on, and strict mode drops those replies. ip_forward is left alone because
 * Docker needs it.
 */
export const SYSCTL_CONTENT = `# Written by Dokploy's security baseline. Remove this file to undo it.
net.ipv4.conf.all.rp_filter = 2
net.ipv4.conf.default.rp_filter = 2
net.ipv4.tcp_syncookies = 1
net.ipv4.conf.all.accept_redirects = 0
net.ipv4.conf.default.accept_redirects = 0
net.ipv4.conf.all.secure_redirects = 0
net.ipv4.conf.default.secure_redirects = 0
net.ipv4.conf.all.send_redirects = 0
net.ipv4.conf.default.send_redirects = 0
net.ipv6.conf.all.accept_redirects = 0
net.ipv6.conf.default.accept_redirects = 0
net.ipv4.conf.all.accept_source_route = 0
net.ipv4.conf.default.accept_source_route = 0
net.ipv6.conf.all.accept_source_route = 0
net.ipv6.conf.default.accept_source_route = 0
net.ipv4.conf.all.log_martians = 1
net.ipv4.conf.default.log_martians = 1
net.ipv4.icmp_echo_ignore_broadcasts = 1
`;

/** Addresses fail2ban must never ban, so Dokploy can't lock itself out by retrying. */
export const fail2banJail = (sshPort: number, ignore: string[]) =>
	`[sshd]
enabled = true
port = ${Math.trunc(sshPort)}
maxretry = 5
findtime = 10m
bantime = 1h
ignoreip = ${["127.0.0.1/8", "::1", ...ignore.filter(isCidr)].join(" ")}
`;

export const REBOOT_WINDOW = /^([01]\d|2[0-3]):[0-5]\d$/;

export const aptUnattended = (rebootWindow: string | null) => {
	const reboot = !!rebootWindow && REBOOT_WINDOW.test(rebootWindow);
	return `// Written by Dokploy's security baseline. Security updates only, as Debian and Ubuntu set them up.
Unattended-Upgrade::Automatic-Reboot "${reboot ? "true" : "false"}";
${reboot ? `Unattended-Upgrade::Automatic-Reboot-Time "${rebootWindow}";\n` : ""}`;
};

export const APT_PERIODIC_CONTENT = `APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
`;

const firewallPiece = (rendered: RenderedFirewall) => `piece_firewall() {
	[ "$ROLLBACK_OK" = yes ] || { echo "RESULT skipped this host has no systemd, so a rollback couldn't outlive Dokploy's helper; left alone rather than risk a lockout"; return 0; }
	if [ "\${FIREWALLD:-}" = active ]; then
		echo "RESULT skipped firewalld is running here; Dokploy doesn't replace it"
		return 0
	fi
	if ! command -v ufw >/dev/null 2>&1; then
		install_pkg ufw || true
	fi
	if ! command -v ufw >/dev/null 2>&1; then
		echo "RESULT failed ufw isn't available from this server's package manager ($PM); install it by hand and apply again"
		return 1
	fi
	DIR=${RULES_DIR}
	mkdir -p "$DIR"
${rulesSection(rendered, "deny")}
	echo "${rendered.hash}" > "$DIR/applied.hash"
	echo "RESULT applied ${rendered.ufw.length} ufw rules, published ports covered over IPv4 and IPv6"
}`;

const sshPiece = (keepPasswords: boolean) => {
	const content = sshdDropIn(keepPasswords);
	return `piece_ssh() {
	[ "$ROLLBACK_OK" = yes ] || { echo "RESULT skipped this host has no systemd, so a rollback couldn't outlive Dokploy's helper; left alone rather than risk a lockout"; return 0; }
	F=${SSHD_DROPIN}
	if [ ! -d /etc/ssh/sshd_config.d ] || ! grep -Eqi '^[[:space:]]*Include[[:space:]].*sshd_config\\.d' /etc/ssh/sshd_config 2>/dev/null; then
		echo "RESULT skipped sshd_config doesn't read sshd_config.d, so a drop-in would do nothing"
		return 0
	fi
	SSHD=$(command -v sshd 2>/dev/null || echo /usr/sbin/sshd)
${writeFile("$F.next", content, "SSHDCONF")}
	if [ -f "$F" ] && cmp -s "$F" "$F.next"; then
		rm -f "$F.next"
		echo "RESULT unchanged ${keepPasswords ? "password login kept on" : "key login only"}"
		return 0
	fi
	mv "$F.next" "$F"
	chmod 644 "$F"
	if ! "$SSHD" -t >"$BDIR/sshd.check" 2>&1; then
		if [ -f "$BDIR/sshd.backup" ]; then cp "$BDIR/sshd.backup" "$F"; else rm -f "$F"; fi
		echo "RESULT failed sshd -t refused the drop-in, so it was removed: $(head -1 "$BDIR/sshd.check")"
		return 1
	fi
	if ! svc reload ssh sshd; then
		kill -HUP "$(cat /run/sshd.pid 2>/dev/null || pgrep -o -x sshd)" 2>/dev/null || { echo "RESULT failed couldn't reload sshd"; return 1; }
	fi
	echo "RESULT applied ${keepPasswords ? "password login kept on because someone used it in the last 30 days" : "key login only"}"
}`;
};

const fail2banPiece = (sshPort: number, ignore: string[]) => `piece_fail2ban() {
	if ! command -v fail2ban-client >/dev/null 2>&1; then
		install_pkg fail2ban || true
	fi
	if ! command -v fail2ban-client >/dev/null 2>&1; then
		echo "RESULT skipped fail2ban isn't available here; the firewall rate-limits SSH instead"
		return 0
	fi
	mkdir -p /etc/fail2ban/jail.d
${writeFile(FAIL2BAN_JAIL, fail2banJail(sshPort, ignore), "JAIL")}
	if [ ! -f /var/log/auth.log ] && [ ! -f /var/log/secure ]; then
		echo "backend = systemd" >> ${FAIL2BAN_JAIL}
	fi
	svc enable fail2ban || true
	svc restart fail2ban || { echo "RESULT failed fail2ban is installed but didn't start"; return 1; }
	echo "RESULT applied sshd jail: 5 failures in 10 minutes bans for an hour"
}`;

const updatesPiece = (rebootWindow: string | null) => `piece_updates() {
	case "$PM" in
	apt)
		if [ ! -d /etc/apt/apt.conf.d ]; then echo "RESULT skipped no /etc/apt/apt.conf.d"; return 0; fi
		command -v unattended-upgrade >/dev/null 2>&1 || install_pkg unattended-upgrades || { echo "RESULT failed couldn't install unattended-upgrades"; return 1; }
${writeFile(APT_PERIODIC, APT_PERIODIC_CONTENT, "PERIODIC")}
${writeFile(APT_UNATTENDED, aptUnattended(rebootWindow), "UNATTENDED")}
		echo "RESULT applied security updates install daily${rebootWindow ? `, reboots at ${rebootWindow} when needed` : ", no automatic reboots"}"
		;;
	dnf)
		command -v dnf-automatic >/dev/null 2>&1 || [ -f /etc/dnf/automatic.conf ] || install_pkg dnf-automatic || { echo "RESULT failed couldn't install dnf-automatic"; return 1; }
		C=/etc/dnf/automatic.conf
		[ -f "$C" ] || { echo "RESULT failed no $C after installing dnf-automatic"; return 1; }
		sed -i 's/^upgrade_type *=.*/upgrade_type = security/; s/^apply_updates *=.*/apply_updates = yes/' "$C"
		sed -i 's/^reboot *=.*/reboot = ${rebootWindow ? "when-needed" : "never"}/' "$C"
		svc enable dnf-automatic.timer || true
		svc start dnf-automatic.timer || true
		echo "RESULT applied dnf-automatic installs security updates${rebootWindow ? " and reboots when needed" : ", no automatic reboots"}"
		;;
	apk) echo "RESULT skipped Alpine has no automatic security updates" ;;
	*) echo "RESULT skipped no supported package manager for automatic updates" ;;
	esac
}`;

const sysctlPiece = () => `piece_sysctl() {
	F=${SYSCTL_FILE}
	mkdir -p /etc/sysctl.d
${writeFile("$F.next", SYSCTL_CONTENT, "SYSCTL")}
	if [ -f "$F" ] && cmp -s "$F" "$F.next"; then rm -f "$F.next"; echo "RESULT unchanged"; return 0; fi
	mv "$F.next" "$F"
	sysctl --system >/dev/null 2>&1 || sysctl -e -p "$F" >/dev/null 2>&1 || true
	if [ "$(sysctl -n net.ipv4.tcp_syncookies 2>/dev/null)" != 1 ]; then
		echo "RESULT failed the kernel settings were written but didn't load"
		return 1
	fi
	echo "RESULT applied rp_filter, SYN cookies, no redirects or source routing, martians logged"
}`;

export type BaselineScriptOptions = {
	pieces: BaselinePiece[];
	rendered: RenderedFirewall | null;
	keepPasswords: boolean;
	sshPort: number;
	/** Addresses Dokploy connects from, never banned. */
	ignore: string[];
	rebootWindow: string | null;
	rollbackSeconds: number;
};

/**
 * One script, one step per piece. Each step runs in its own subshell and
 * reports one STEP line, so a piece that fails doesn't stop the rest. The
 * rollback covers the two pieces that can cut access, the firewall and the
 * sshd drop-in, and fires unless Dokploy confirms over a fresh connection.
 */
export const baselineScript = (options: BaselineScriptOptions) => {
	const pieces = PIECES.filter((piece) => options.pieces.includes(piece));
	const bodies: Record<BaselinePiece, () => string> = {
		firewall: () =>
			options.rendered
				? firewallPiece(options.rendered)
				: `piece_firewall() { echo "RESULT skipped nothing to apply"; }`,
		ssh: () => sshPiece(options.keepPasswords),
		fail2ban: () => fail2banPiece(options.sshPort, options.ignore),
		updates: () => updatesPiece(options.rebootWindow),
		sysctl: () => sysctlPiece(),
	};
	return `set -u
BDIR=${BASELINE_DIR}
mkdir -p "$BDIR"
${PM_DETECT}
if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then echo active > "$BDIR/ufw.was"; else echo inactive > "$BDIR/ufw.was"; fi
if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet firewalld 2>/dev/null; then FIREWALLD=active; fi
${INSTALL}
${SERVICE}

iptables-save > "$BDIR/iptables.backup" 2>/dev/null || true
ip6tables-save > "$BDIR/ip6tables.backup" 2>/dev/null || true
rm -rf "$BDIR/ufw.backup"
if [ -d /etc/ufw ]; then cp -a /etc/ufw "$BDIR/ufw.backup"; fi
if [ -f ${SSHD_DROPIN} ]; then cp ${SSHD_DROPIN} "$BDIR/sshd.backup"; else rm -f "$BDIR/sshd.backup"; fi

cat > "$BDIR/rollback.sh" <<'ROLLBACK'
#!/bin/sh
BDIR=${BASELINE_DIR}
[ -f "$BDIR/confirmed" ] && exit 0
${UFW_RESTORE("$BDIR")}
if [ -f "$BDIR/sshd.backup" ]; then cp "$BDIR/sshd.backup" ${SSHD_DROPIN}; else rm -f ${SSHD_DROPIN}; fi
systemctl reload ssh >/dev/null 2>&1 || systemctl reload sshd >/dev/null 2>&1 || kill -HUP "$(cat /run/sshd.pid 2>/dev/null)" 2>/dev/null || true
echo "dokploy baseline rolled back at $(date -Is)" >> "$BDIR/rollback.log"
ROLLBACK
chmod +x "$BDIR/rollback.sh"
rm -f "$BDIR/confirmed"
if command -v systemd-run >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
	systemctl stop dokploy-baseline-rollback.timer dokploy-baseline-rollback.service >/dev/null 2>&1 || true
	systemctl reset-failed dokploy-baseline-rollback.service >/dev/null 2>&1 || true
fi
if command -v systemd-run >/dev/null 2>&1 && [ -d /run/systemd/system ] && systemd-run --unit=dokploy-baseline-rollback --on-active=${Math.trunc(options.rollbackSeconds)} "$BDIR/rollback.sh" >/dev/null 2>&1; then
	echo systemd > "$BDIR/rollback.mode"
	ROLLBACK_OK=yes
elif [ "\${DOKPLOY_HOST_HELPER:-}" = 1 ]; then
	# A background sleep would die with the helper container, leaving no rollback.
	echo none > "$BDIR/rollback.mode"
	ROLLBACK_OK=no
else
	nohup sh -c 'sleep ${Math.trunc(options.rollbackSeconds)}; ${BASELINE_DIR}/rollback.sh' >/dev/null 2>&1 &
	echo $! > "$BDIR/rollback.pid"
	echo nohup > "$BDIR/rollback.mode"
	ROLLBACK_OK=yes
fi
echo ARMED

${pieces.map((piece) => bodies[piece]()).join("\n\n")}

run_piece() {
	out=$( (set -e; "piece_$1") 2>&1 )
	rc=$?
	result=$(printf '%s\\n' "$out" | grep '^RESULT ' | tail -1)
	if [ -n "$result" ]; then
		echo "STEP $1 \${result#RESULT }"
	elif [ "$rc" -eq 0 ]; then
		echo "STEP $1 applied"
	else
		echo "STEP $1 failed $(printf '%s\\n' "$out" | tail -1)"
	fi
}
${pieces.map((piece) => `run_piece ${piece}`).join("\n")}
echo DONE
`;
};

/** Run over a fresh connection: cancels the rollback that was armed. */
export const baselineConfirmScript = () => `BDIR=${BASELINE_DIR}
touch "$BDIR/confirmed"
if [ -f "$BDIR/rollback.pid" ]; then
	kill "$(cat "$BDIR/rollback.pid")" 2>/dev/null || true
	rm -f "$BDIR/rollback.pid"
fi
systemctl stop dokploy-baseline-rollback.timer >/dev/null 2>&1 || true
systemctl stop dokploy-baseline-rollback.service >/dev/null 2>&1 || true
echo CONFIRMED
`;

const STATUSES: BaselineStepStatus[] = [
	"applied",
	"unchanged",
	"skipped",
	"failed",
];

export const parseSteps = (stdout: string): BaselineStep[] =>
	stdout
		.split("\n")
		.map((line) => line.match(/^STEP (\w+) (\w+) ?(.*)$/))
		.filter((match): match is RegExpMatchArray => !!match)
		.filter(
			(match) =>
				PIECES.includes(match[1] as BaselinePiece) &&
				STATUSES.includes(match[2] as BaselineStepStatus),
		)
		.map((match) => ({
			piece: match[1] as BaselinePiece,
			status: match[2] as BaselineStepStatus,
			detail: (match[3] ?? "").trim().slice(0, 400),
		}));

/** What is in place now, for the hourly drift check. */
export const inspectBaselineScript = () => `RULES=${RULES_DIR}
sum() { if [ -f "$1" ]; then sha256sum "$1" | cut -c1-64; else echo none; fi; }
echo "FW_HASH=$(cat "$RULES/applied.hash" 2>/dev/null || echo none)"
echo "UFW=$(ufw status 2>/dev/null | head -1 | awk '{print $2}')"
echo "SSHD=$(sum ${SSHD_DROPIN})"
echo "SYSCTL=$(sum ${SYSCTL_FILE})"
if command -v fail2ban-client >/dev/null 2>&1 && fail2ban-client status sshd >/dev/null 2>&1; then echo "F2B=active"; else echo "F2B=inactive"; fi
if [ -f ${APT_UNATTENDED} ] || grep -qs '^apply_updates *= *yes' /etc/dnf/automatic.conf; then echo "UPDATES=on"; else echo "UPDATES=off"; fi
`;

export const parseInspect = (stdout: string) =>
	Object.fromEntries(
		stdout
			.split("\n")
			.map((line) => line.match(/^([A-Z0-9_]+)=(.*)$/))
			.filter((match): match is RegExpMatchArray => !!match)
			.map((match) => [match[1] as string, (match[2] ?? "").trim()]),
	) as Record<string, string>;
