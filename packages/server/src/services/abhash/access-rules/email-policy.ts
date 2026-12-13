import { eq } from "drizzle-orm";
import { db } from "../../../db";
import { abhashMemberExternal, invitation, member } from "../../../db/schema";
import { getSetting, setSetting } from "../flags";
import { inviteExternalFor } from "./invite-external";

/**
 * Which addresses may join an organization. Owners are never checked: the
 * policy governs joining, not signing in.
 */
export type EmailDomainPolicy = {
	/** Empty means any domain that is not blocked. */
	allowed: string[];
	/** Wins over allowed. */
	blocked: string[];
	/** Single addresses that may join whatever their domain. */
	exceptions: string[];
	/** External members may come from any domain that is not blocked. */
	externalsAnyDomain: boolean;
};

export type EmailCheck = { ok: true } | { ok: false; reason: string };

export const DEFAULT_EMAIL_POLICY: EmailDomainPolicy = {
	allowed: [],
	blocked: [],
	exceptions: [],
	externalsAnyDomain: true,
};

const DOMAIN_RE = /^(\*\.)?([a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const keyOf = (organizationId: string) =>
	`access.emailPolicy:${organizationId}`;

export const domainOf = (email: string) => {
	const normalized = email.trim().toLowerCase();
	return normalized.slice(normalized.lastIndexOf("@") + 1);
};

/** "example.com" matches only itself; "*.example.com" matches its subdomains only. */
export const matchesDomain = (domain: string, entry: string) => {
	if (entry.startsWith("*.")) return domain.endsWith(entry.slice(1));
	return domain === entry;
};

const clean = (values: string[]) => [
	...new Set(
		values.map((v) => v.trim().toLowerCase().replace(/^@/, "")).filter(Boolean),
	),
];

/** Lowercases and dedupes the lists; throws with the first entry that is not a domain or address. */
export const normalizePolicy = (
	input: Partial<EmailDomainPolicy>,
): EmailDomainPolicy => {
	const policy = {
		allowed: clean(input.allowed ?? []),
		blocked: clean(input.blocked ?? []),
		exceptions: clean(input.exceptions ?? []),
		externalsAnyDomain: input.externalsAnyDomain ?? true,
	};
	for (const domain of [...policy.allowed, ...policy.blocked]) {
		if (!DOMAIN_RE.test(domain)) {
			throw new Error(`${domain} isn't a domain, like example.com`);
		}
	}
	for (const email of policy.exceptions) {
		if (!EMAIL_RE.test(email)) {
			throw new Error(`${email} isn't an email address`);
		}
	}
	return policy;
};

export const checkEmailAllowed = (
	policy: EmailDomainPolicy,
	email: string,
	opts: { external?: boolean } = {},
): EmailCheck => {
	const address = email.trim().toLowerCase();
	const domain = domainOf(address);
	if (policy.exceptions.includes(address)) return { ok: true };
	if (policy.blocked.some((entry) => matchesDomain(domain, entry))) {
		return {
			ok: false,
			reason: `${domain} addresses can't join this organization`,
		};
	}
	if (policy.allowed.length === 0) return { ok: true };
	if (opts.external && policy.externalsAnyDomain) return { ok: true };
	if (policy.allowed.some((entry) => matchesDomain(domain, entry))) {
		return { ok: true };
	}
	return {
		ok: false,
		reason: `${domain} isn't an allowed email domain for this organization`,
	};
};

export const getEmailPolicy = async (
	organizationId: string,
): Promise<EmailDomainPolicy> => ({
	...DEFAULT_EMAIL_POLICY,
	...(await getSetting<Partial<EmailDomainPolicy>>(keyOf(organizationId), {})),
});

export const saveEmailPolicy = async (
	organizationId: string,
	input: Partial<EmailDomainPolicy>,
	updatedBy: string,
): Promise<EmailDomainPolicy> => {
	const policy = normalizePolicy(input);
	await setSetting(keyOf(organizationId), policy, updatedBy);
	return policy;
};

/** Why `email` may not join the organization, or null when it may. */
export const joinError = async (
	organizationId: string,
	email: string,
	opts: { external?: boolean } = {},
): Promise<string | null> => {
	const result = checkEmailAllowed(
		await getEmailPolicy(organizationId),
		email,
		opts,
	);
	return result.ok ? null : result.reason;
};

/** The same check for someone joining through an invitation, which may mark them external. */
export const invitationJoinError = async (
	invitationId: string,
	email: string,
): Promise<string | null> => {
	const row = await db.query.invitation.findFirst({
		where: eq(invitation.id, invitationId),
		columns: { organizationId: true },
	});
	if (!row) return null;
	const external = !!(await inviteExternalFor(invitationId));
	return joinError(row.organizationId, email, { external });
};

export type MemberOutsidePolicy = {
	memberId: string;
	userId: string;
	email: string;
	role: string;
	external: boolean;
	reason: string;
};

/** Members who would not be let in today. Owners are left out: the policy never applies to them. */
export const membersOutsidePolicy = async (
	organizationId: string,
	policy?: EmailDomainPolicy,
): Promise<MemberOutsidePolicy[]> => {
	const rules = policy ?? (await getEmailPolicy(organizationId));
	const [rows, externals] = await Promise.all([
		db.query.member.findMany({
			where: eq(member.organizationId, organizationId),
			columns: { id: true, userId: true, role: true },
			with: { user: { columns: { email: true } } },
		}),
		db.query.abhashMemberExternal.findMany({
			where: eq(abhashMemberExternal.organizationId, organizationId),
			columns: { memberId: true },
		}),
	]);
	const externalIds = new Set(externals.map((e) => e.memberId));
	const out: MemberOutsidePolicy[] = [];
	for (const row of rows) {
		if (row.role === "owner" || row.user.email.endsWith(".invalid")) continue;
		const external = externalIds.has(row.id);
		const result = checkEmailAllowed(rules, row.user.email, { external });
		if (!result.ok) {
			out.push({
				memberId: row.id,
				userId: row.userId,
				email: row.user.email,
				role: row.role,
				external,
				reason: result.reason,
			});
		}
	}
	return out;
};
