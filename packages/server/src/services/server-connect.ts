import { createHmac, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { betterAuthSecret } from "../lib/auth-secret";

export const CONNECT_TOKEN_TTL_SECONDS = 30 * 60;

export type ConnectTokenPayload = {
	sshKeyId: string;
	userId: string;
	expiresAt: number;
	serverType: "deploy" | "build" | "both";
	enableDockerCleanup: boolean;
	onboarding?: boolean;
	/** Login user to create or reuse with passwordless sudo; root when absent. */
	sshUser?: string;
};

const ID_PATTERN = /^[A-Za-z0-9_-]+$/;

// Keyed with the SSH key's private key too: betterAuthSecret can still be the
// public legacy default on old installs.
const signingKey = (privateKey: string) =>
	createHmac("sha256", betterAuthSecret)
		.update(`server-connect:${privateKey}`)
		.digest();

// Truncated to 128 bits to keep the command short enough to paste.
const sign = (body: string, privateKey: string) =>
	createHmac("sha256", signingKey(privateKey))
		.update(body)
		.digest()
		.subarray(0, 16)
		.toString("base64url");

export const SSH_USER_PATTERN = /^[a-z_][a-z0-9_-]{0,31}$/;

const ROLE_CODE = { deploy: "d", build: "b", both: "x" } as const;

const encodePayload = (payload: ConnectTokenPayload) =>
	[
		payload.sshKeyId,
		payload.userId,
		payload.expiresAt.toString(36),
		`${ROLE_CODE[payload.serverType]}${payload.enableDockerCleanup ? 1 : 0}${payload.onboarding ? "o" : ""}${payload.sshUser && payload.sshUser !== "root" ? `u${payload.sshUser}` : ""}`,
	].join(".");

export const createConnectToken = (
	payload: ConnectTokenPayload,
	privateKey: string,
) => {
	const body = encodePayload(payload);
	return `${body}.${sign(body, privateKey)}`;
};

export const decodeConnectToken = (
	token: string,
): ConnectTokenPayload | null => {
	const parts = token.split(".");
	if (parts.length !== 5) return null;
	const [sshKeyId, userId, expires, flags] = parts as [
		string,
		string,
		string,
		string,
		string,
	];
	if (!ID_PATTERN.test(sshKeyId) || !ID_PATTERN.test(userId)) return null;
	const flagMatch = /^([dbx])([01])(o?)(?:u([a-z_][a-z0-9_-]{0,31}))?$/.exec(
		flags,
	);
	if (!/^[0-9a-z]+$/.test(expires) || !flagMatch) return null;
	const sshUser = flagMatch[4];
	return {
		sshKeyId,
		userId,
		expiresAt: Number.parseInt(expires, 36),
		serverType:
			flags[0] === "b" ? "build" : flags[0] === "x" ? "both" : "deploy",
		enableDockerCleanup: flags[1] === "1",
		...(flagMatch[3] === "o" && { onboarding: true }),
		...(sshUser && { sshUser }),
	};
};

export const verifyConnectToken = (
	token: string,
	privateKey: string,
	now = Date.now(),
): "valid" | "invalid" | "expired" => {
	const payload = decodeConnectToken(token);
	if (!payload) return "invalid";
	const body = token.slice(0, token.lastIndexOf("."));
	const expected = Buffer.from(sign(body, privateKey));
	const received = Buffer.from(token.slice(token.lastIndexOf(".") + 1));
	if (
		body !== encodePayload(payload) ||
		expected.length !== received.length ||
		!timingSafeEqual(expected, received)
	) {
		return "invalid";
	}
	if (payload.expiresAt * 1000 < now) return "expired";
	return "valid";
};

const REGISTER_URL_PATTERN =
	/^https?:\/\/[A-Za-z0-9.:[\]-]+\/api\/connect\/[A-Za-z0-9_.-]+$/;

export const buildConnectScript = ({
	publicKey,
	registerUrl,
	setup = false,
	sshUser = "root",
}: {
	publicKey: string;
	registerUrl: string;
	setup?: boolean;
	sshUser?: string;
}) => {
	const key = publicKey.trim();
	if (!REGISTER_URL_PATTERN.test(registerUrl)) {
		throw new Error("Invalid register URL");
	}
	if (!/^[A-Za-z0-9+/=@. -]+$/.test(key)) {
		throw new Error("Invalid public key");
	}
	if (!SSH_USER_PATTERN.test(sshUser)) {
		throw new Error("Invalid user name");
	}
	const postUrl = setup ? `${registerUrl}?setup=true` : registerUrl;
	const reportUrl = `${registerUrl}?failed=true`;
	const user = sshUser;
	const userSteps =
		user === "root"
			? "  home=/root"
			: `  if ! id -u '${user}' >/dev/null 2>&1; then
    echo "Creating the user ${user}..."
    useradd -m -s /bin/bash '${user}' || fail "Could not create the user ${user}."
  fi
  home=$(getent passwd '${user}' | cut -d: -f6)
  [ -n "$home" ] || fail "Could not find the home folder of ${user}."
  local sudoers=/etc/sudoers.d/90-dokploy-${user}
  echo '${user} ALL=(ALL) NOPASSWD:ALL' > "$sudoers"
  chmod 440 "$sudoers"
  if command -v visudo >/dev/null 2>&1 && ! visudo -cf "$sudoers" >/dev/null 2>&1; then
    rm -f "$sudoers"
    fail "Could not give ${user} passwordless sudo."
  fi
  if getent group docker >/dev/null 2>&1; then usermod -aG docker '${user}' || true; fi`;
	const dockerSteps = setup
		? `  if ! command -v docker >/dev/null 2>&1; then
    echo "Installing Docker..."
    command -v curl >/dev/null 2>&1 || fail "curl is missing on this server."
    curl -fsSL https://get.docker.com | sh > /tmp/dokploy-docker-install.log 2>&1 ||
      fail "Docker did not install. The log is in /tmp/dokploy-docker-install.log on the server."
  fi`
		: "";
	return `#!/usr/bin/env bash
set -euo pipefail
fail() {
  echo "$1" >&2
  curl -fsS -m 10 -o /dev/null --data-urlencode "error=$1" '${reportUrl}' 2>/dev/null || true
  exit 1
}
main() {
  if [ "$(id -u)" -ne 0 ]; then
    echo "Run this command as root (with sudo)." >&2
    exit 1
  fi
${dockerSteps}
  local home
${userSteps}
  local keys="$home/.ssh/authorized_keys"
  mkdir -p "$home/.ssh"
  chmod 700 "$home/.ssh"
  touch "$keys"
  chmod 600 "$keys"
  if [ -s "$keys" ] && [ -n "$(tail -c1 "$keys")" ]; then echo >> "$keys"; fi
  grep -qxF '${key}' "$keys" || echo '${key}' >> "$keys"
${
	user === "root"
		? ""
		: `  chown -R '${user}': "$home/.ssh"
`
}  restorecon -R "$home/.ssh" 2>/dev/null || true
  local body code
  body=$(mktemp)
  # IPv4 first: Dokploy saves the address this request comes from and SSHes to it.
  code=$(curl -4 -sSL --post301 --post302 --post303 -o "$body" -w '%{http_code}' --data '' '${postUrl}' 2>/dev/null) ||
    code=$(curl -sSL --post301 --post302 --post303 -o "$body" -w '%{http_code}' --data '' '${postUrl}') ||
    { echo "Could not reach Dokploy." >&2; rm -f "$body"; exit 1; }
  cat "$body"; echo
  rm -f "$body"
  [ "$code" = "200" ] || exit 1
}
main "$@"
`;
};

export const buildConnectErrorScript = (message: string) =>
	`#!/usr/bin/env bash
echo '${message.replace(/'/g, "")}' >&2
exit 1
`;

export const getConnectClientIp = (
	headers: Record<string, string | string[] | undefined>,
	remoteAddress: string | undefined,
) => {
	const header = (name: string) => {
		const value = headers[name];
		return (Array.isArray(value) ? value[0] : value)?.split(",")[0]?.trim();
	};
	// Behind Cloudflare, Traefik puts the Cloudflare edge in X-Forwarded-For.
	// Whoever sends these headers already holds the token, so spoofing only
	// mislabels their own server.
	const ip = (
		header("cf-connecting-ip") ||
		header("x-forwarded-for") ||
		remoteAddress ||
		""
	).replace(/^::ffff:/, "");
	return isIP(ip) ? ip : null;
};

export type ConnectFailure = { message: string; at: number };

// Process memory is enough: the command lives for 30 minutes and the panel
// polls the same process that served it. Shared through globalThis because
// the HTTP route and tRPC can be bundled as separate module graphs.
const failureStore = globalThis as unknown as {
	__dokployConnectFailures?: Map<string, ConnectFailure>;
};
failureStore.__dokployConnectFailures ??= new Map();
const failures = failureStore.__dokployConnectFailures;

const MAX_FAILURE_LENGTH = 500;

export const recordConnectFailure = (
	sshKeyId: string,
	message: string,
	now = Date.now(),
): void => {
	for (const [id, entry] of failures) {
		if (now - entry.at > CONNECT_TOKEN_TTL_SECONDS * 2000) failures.delete(id);
	}
	failures.set(sshKeyId, {
		message: message
			.replace(/\p{Cc}/gu, " ")
			.trim()
			.slice(0, MAX_FAILURE_LENGTH),
		at: now,
	});
};

export const getConnectFailure = (sshKeyId: string): ConnectFailure | null =>
	failures.get(sshKeyId) ?? null;

export const clearConnectFailure = (sshKeyId: string): void => {
	failures.delete(sshKeyId);
};
