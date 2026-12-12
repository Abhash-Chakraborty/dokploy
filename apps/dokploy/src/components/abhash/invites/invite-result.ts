export type InviteAccess = {
	role: string;
	scopes: { type: "project" | "environment"; id: string }[];
};

export type InviteResultInput = {
	id: string;
	email: string;
	role: string;
	expiresAt: Date | string;
	access?: InviteAccess | null;
};

export type InviteResult = {
	link: string;
	email: string;
	roleLabel: string;
	expiry: { label: string; expired: boolean };
	access: string[];
	showEmailNote: boolean;
};

const BUILTIN_ROLE_LABELS: Record<string, string> = {
	owner: "Owner",
	admin: "Admin",
	member: "Member",
};

export const inviteLink = (origin: string, invitationId: string) =>
	`${origin.replace(/\/+$/, "")}/invitation?token=${encodeURIComponent(invitationId)}`;

export const expiryLabel = (
	expiresAt: Date | string,
	now: Date = new Date(),
): { label: string; expired: boolean } => {
	const ms = new Date(expiresAt).getTime() - now.getTime();
	if (Number.isNaN(ms)) return { label: "No expiry date", expired: false };
	if (ms <= 0) return { label: "Expired", expired: true };
	const minutes = Math.floor(ms / 60_000);
	const hours = Math.floor(minutes / 60);
	const days = Math.floor(hours / 24);
	const plural = (n: number, unit: string) =>
		`${n} ${unit}${n === 1 ? "" : "s"}`;
	if (days >= 2)
		return { label: `Expires in ${plural(days, "day")}`, expired: false };
	if (hours >= 1)
		return { label: `Expires in ${plural(hours, "hour")}`, expired: false };
	return {
		label: `Expires in ${plural(Math.max(minutes, 1), "minute")}`,
		expired: false,
	};
};

export const roleLabel = (role: string) => BUILTIN_ROLE_LABELS[role] ?? role;

export const accessSummary = (
	access: InviteAccess | null | undefined,
	names: {
		role?: (role: string) => string | undefined;
		scope?: (type: "project" | "environment", id: string) => string | undefined;
	} = {},
): string[] => {
	if (!access?.scopes.length) return [];
	const role = names.role?.(access.role) ?? access.role;
	return access.scopes.map((scope) => {
		const where =
			names.scope?.(scope.type, scope.id) ??
			(scope.type === "project" ? "a project" : "an environment");
		return `${role} on ${where}`;
	});
};

// Cloud sends invitations itself; an email already sent needs no note either.
export const shouldShowEmailNote = (input: {
	isCloud: boolean;
	emailProviderCount: number;
	emailSent: boolean;
}) => !input.isCloud && !input.emailSent && input.emailProviderCount === 0;

export const buildInviteResult = (
	invitation: InviteResultInput,
	context: {
		origin: string;
		isCloud: boolean;
		emailProviderCount: number;
		emailSent: boolean;
		now?: Date;
		roleName?: (role: string) => string | undefined;
		scopeName?: (
			type: "project" | "environment",
			id: string,
		) => string | undefined;
	},
): InviteResult => ({
	link: inviteLink(context.origin, invitation.id),
	email: invitation.email,
	roleLabel: roleLabel(invitation.role),
	expiry: expiryLabel(invitation.expiresAt, context.now),
	access: accessSummary(invitation.access, {
		role: context.roleName,
		scope: context.scopeName,
	}),
	showEmailNote: shouldShowEmailNote(context),
});
