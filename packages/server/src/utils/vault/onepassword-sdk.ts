import { createHash } from "node:crypto";
import type { Client } from "@1password/sdk";

const MAX_CLIENTS = 8;

// Creating a client signs in to 1Password, so keep one per token per process.
const shared = globalThis as unknown as {
	__abhashOnePassword?: Map<string, Promise<Client>>;
};
shared.__abhashOnePassword ??= new Map();
const clients = shared.__abhashOnePassword;

/** A 1Password client for a service account token. 1Password docs: https://www.1password.dev/sdks/ */
export const onePasswordSdk = (token: string): Promise<Client> => {
	const key = createHash("sha256").update(token).digest("hex");
	const cached = clients.get(key);
	if (cached) return cached;
	const client = import("@1password/sdk").then((mod) => {
		// The package is CommonJS; depending on the bundler its exports arrive
		// as named exports or under default.
		const sdk = mod.default ?? mod;
		return sdk.createClient({
			auth: token,
			integrationName: "Dokploy",
			integrationVersion: "v1",
		});
	});
	// A failed sign-in must not stay cached: the token may be fixed next time.
	client.catch(() => clients.delete(key));
	if (clients.size >= MAX_CLIENTS) {
		const oldest = clients.keys().next().value;
		if (oldest) clients.delete(oldest);
	}
	clients.set(key, client);
	return client;
};

/** 1Password's own errors can be long and mention internals; keep the useful part. */
export const onePasswordError = (error: unknown) => {
	const text = error instanceof Error ? error.message : String(error);
	if (/unauthori[sz]ed|invalid.*token|authentication/i.test(text)) {
		return "1Password refused the service account token";
	}
	if (/rate limit/i.test(text))
		return "1Password rate limit reached, retrying later";
	if (/permission|forbidden|not allowed/i.test(text)) {
		return "The service account may not write to this vault. Give it read and write access to the vault.";
	}
	return `1Password: ${text.split("\n")[0]?.slice(0, 300)}`;
};
