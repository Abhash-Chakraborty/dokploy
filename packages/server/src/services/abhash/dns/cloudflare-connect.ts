import { TRPCError } from "@trpc/server";
import { cloudflareClient } from "../../../utils/dns/cloudflare";
import {
	createDnsProvider,
	findDnsProvidersByOrganizationId,
} from "../../dns-provider";

export type CloudflareTokenCheck = {
	zoneCount: number;
	zones: string[];
	accounts: { id: string; name: string }[];
};

/** Lists the zones a pasted token can see, which proves it works. */
export const checkCloudflareToken = async (
	apiToken: string,
): Promise<CloudflareTokenCheck> => {
	try {
		const zones = await cloudflareClient.listZones({
			providerType: "cloudflare",
			apiToken,
		});
		const accounts = new Map<string, string>();
		for (const zone of zones) {
			if (zone.accountId) {
				accounts.set(zone.accountId, zone.accountName ?? zone.accountId);
			}
		}
		return {
			zoneCount: zones.length,
			zones: zones.map((zone) => zone.name).sort(),
			accounts: [...accounts].map(([id, name]) => ({ id, name })),
		};
	} catch (error) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message:
				error instanceof Error
					? error.message
					: "Cloudflare did not accept this token",
		});
	}
};

const slug = (value: string) =>
	value
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 40);

/** A provider name that fits the name rules and isn't taken in the organization. */
export const cloudflareProviderName = (
	accountName: string | undefined,
	taken: string[],
) => {
	const account = accountName ? slug(accountName) : "";
	const base = account ? `cloudflare-${account}` : "cloudflare";
	const names = new Set(taken);
	if (!names.has(base)) return base;
	for (let n = 2; ; n++) {
		if (!names.has(`${base}-${n}`)) return `${base}-${n}`;
	}
};

export const connectCloudflare = async (
	organizationId: string,
	apiToken: string,
	name?: string,
) => {
	const check = await checkCloudflareToken(apiToken);
	const existing = await findDnsProvidersByOrganizationId(organizationId);
	const provider = await createDnsProvider(
		{
			name:
				name ||
				cloudflareProviderName(
					check.accounts[0]?.name,
					existing.map((p) => p.name),
				),
			config: { providerType: "cloudflare", apiToken },
		},
		organizationId,
	);
	return { provider, check };
};
