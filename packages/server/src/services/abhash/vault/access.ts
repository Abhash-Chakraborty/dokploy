export type SecretAccessSubject = {
	type: "user" | "role" | "project";
	id: string;
};

export type SecretRight = "use" | "read" | "manage";

/**
 * Who may do what with one vault secret. An empty list leaves that right to
 * the scope rules. Once any list has an entry, only the people, roles and
 * projects listed get in, at the level of the highest list they are on.
 */
export type SecretAccess = Partial<Record<SecretRight, SecretAccessSubject[]>>;

export const SECRET_RIGHTS: SecretRight[] = ["use", "read", "manage"];

const RANK: Record<SecretRight, number> = { use: 1, read: 2, manage: 3 };

export type SecretAccessor = {
	userId: string;
	role: string;
	admin: boolean;
	/** Whether the secret's scope is one this person already reaches. */
	inScope: boolean;
	projectIds: string[];
};

export const accessIsRestricted = (access: SecretAccess | null | undefined) =>
	SECRET_RIGHTS.some((right) => (access?.[right]?.length ?? 0) > 0);

const matches = (subject: SecretAccessSubject, who: SecretAccessor) =>
	(subject.type === "user" && subject.id === who.userId) ||
	(subject.type === "role" && subject.id === who.role) ||
	(subject.type === "project" && who.projectIds.includes(subject.id));

/** The highest right this person has on the secret, or null for none. */
export const effectiveSecretRight = (
	access: SecretAccess | null | undefined,
	who: SecretAccessor,
): SecretRight | null => {
	if (who.admin) return "manage";
	if (!accessIsRestricted(access)) return who.inScope ? "manage" : null;
	let best: SecretRight | null = null;
	for (const right of SECRET_RIGHTS) {
		if (access?.[right]?.some((subject) => matches(subject, who))) {
			if (!best || RANK[right] > RANK[best]) best = right;
		}
	}
	return best;
};

export const allowsRight = (have: SecretRight | null, need: SecretRight) =>
	!!have && RANK[have] >= RANK[need];

/**
 * Deploy-time check: when a secret is shared with named projects, only
 * services in those projects may resolve it. Lists of people alone don't
 * limit deploys; they decide who can pick the secret in the editor.
 */
export const projectMayResolve = (
	access: SecretAccess | null | undefined,
	projectId: string,
) => {
	const projects = SECRET_RIGHTS.flatMap(
		(right) => access?.[right] ?? [],
	).filter((subject) => subject.type === "project");
	return projects.length === 0 || projects.some((p) => p.id === projectId);
};
