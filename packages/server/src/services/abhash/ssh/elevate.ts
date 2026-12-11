import { randomBytes } from "node:crypto";

/**
 * Dokploy's remote commands assume root: they write /etc/dokploy, manage
 * Traefik and Docker, and read root's registry logins. Many servers are
 * reached as a non-root user with passwordless sudo instead (a "deploy"
 * user). For those, each command runs under `sudo -n -H bash -c`, so it
 * behaves as it would for root. Users without passwordless sudo keep the old
 * behaviour, and DOKPLOY_REMOTE_SUDO=off turns elevation off.
 */
type Mode = "root" | "sudo" | "plain";

const TTL_MS = 5 * 60_000;
const cache = new Map<string, { mode: Mode; at: number }>();

export const quoteForShell = (value: string) =>
	`'${value.replaceAll("'", `'\\''`)}'`;

export const sudoWrap = (command: string) =>
	`sudo -n -H bash -c ${quoteForShell(command)}`;

export const forgetElevation = (serverId?: string) => {
	if (serverId) cache.delete(serverId);
	else cache.clear();
};

const PROBE =
	'if [ "$(id -u)" -eq 0 ]; then echo root; elif sudo -n true </dev/null >/dev/null 2>&1; then echo sudo; else echo plain; fi';

export const elevationMode = async (
	serverId: string,
	username: () => Promise<string | null | undefined>,
	runRaw: (command: string) => Promise<{ stdout: string }>,
): Promise<Mode> => {
	if (process.env.DOKPLOY_REMOTE_SUDO === "off") return "plain";
	const hit = cache.get(serverId);
	if (hit && Date.now() - hit.at < TTL_MS) return hit.mode;
	const user = await username();
	if (!user || user === "root") {
		cache.set(serverId, { mode: "root", at: Date.now() });
		return "root";
	}
	let mode: Mode = "plain";
	try {
		const { stdout } = await runRaw(PROBE);
		const answer = stdout.trim().split("\n").pop();
		if (answer === "root" || answer === "sudo") mode = answer;
	} catch {
		// An unreachable server is not a reason to change how commands run;
		// don't cache, so the next command probes again.
		return "plain";
	}
	cache.set(serverId, { mode, at: Date.now() });
	return mode;
};

export const elevate = (command: string, mode: Mode) =>
	mode === "sudo" ? sudoWrap(command) : command;

/** A file written over SFTP lands as the login user; move it in as root. */
export const stagedPath = () =>
	`/tmp/.dokploy-upload-${randomBytes(8).toString("hex")}`;

export const moveIntoPlace = (staged: string, target: string) =>
	`mkdir -p "$(dirname ${quoteForShell(target)})" && cat ${quoteForShell(staged)} > ${quoteForShell(target)} && rm -f ${quoteForShell(staged)}`;
